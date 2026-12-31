/**
 * Tests for PropertyDefinitionsList component.
 *
 * Validates:
 *  - Renders the selected space's definitions, the active one by default,
 *    without the internal `is_space`
 *  - Search/filter functionality
 *  - Delete with confirmation
 *  - A built-in shows a lock and offers no edit or delete
 *  - Has no a11y violations (axe)
 */

import { invoke, type InvokeArgs } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { withOps } from '@/__tests__/fixtures'
import { mockInvokeCommands, type TypedInvokeHandlers } from '@/__tests__/helpers/invoke'
import { PropertyDefinitionsList } from '@/components/properties/PropertyDefinitionsList'
import type { AppError, PageResponse, PropertyDefinition } from '@/lib/bindings'
import { i18n, t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { formatPropertyName } from '@/lib/property-utils'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { properties, seedBlocks, spacePropertyDefs } from '@/lib/tauri-mock/seed'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import { useSpaceStore } from '@/stores/space'
import { useUndoStore } from '@/stores/undo'

// Radix Select is mocked globally via the shared mock in src/test-setup.ts
// (see src/__tests__/mocks/ui-select.tsx).

const mockedInvoke = vi.mocked(invoke)

function stubInvoke(handlers: Readonly<TypedInvokeHandlers>): void {
  // The list also loads its usage counts; a test that stubs none shows none.
  mockedInvoke.mockImplementation(
    mockInvokeCommands({
      count_property_usage: () => [],
      list_property_keys: () => [],
      ...handlers,
    }),
  )
}

/** Stub the `list_property_defs` load with one page of definitions. */
function stubDefs(page: PageResponse<PropertyDefinition>): void {
  stubInvoke({ list_property_defs: () => page })
}

function makePropDef(
  key: string,
  valueType = 'text',
  options: string | null = null,
): PropertyDefinition {
  return {
    key,
    value_type: valueType,
    options,
    created_at: '2025-01-15T00:00:00Z',
    builtin: false,
  }
}

/** A built-in definition as `list_property_defs` returns it. */
function makeBuiltinDef(key: string, valueType: string, options: string | null = null) {
  return { ...makePropDef(key, valueType, options), builtin: true }
}

/**
 * `list_property_defs` is cursor-paginated and returns a
 * `PageResponse<PropertyDefinition>` envelope, not a flat array.
 *
 * This used to omit `total_count`, a key `PageResponse` always
 * serialises (`bindings.ts`), so every stub here returned a shape the backend
 * cannot send. Annotating the return type is what makes that a `tsc` failure.
 */
function pageOf(items: PropertyDefinition[]): PageResponse<PropertyDefinition> {
  return { items, next_cursor: null, has_more: false, total_count: null }
}

const PERSONAL = { id: SEED_IDS.SPACE_PERSONAL, name: 'Personal', accent_color: null }
const WORK = { id: SEED_IDS.SPACE_WORK, name: 'Work', accent_color: null }

type User = ReturnType<typeof userEvent.setup>

/** Open the folded list of built-in properties. */
async function unfoldBuiltins(user: User): Promise<void> {
  await user.click(await screen.findByTestId('properties-builtin-toggle'))
}

/** Open `key`'s property sheet from its row. */
async function openSheet(user: User, key: string): Promise<HTMLElement> {
  await user.click(
    await screen.findByRole('button', {
      name: t('propertiesView.editLabel', { key: formatPropertyName(key, t) }),
    }),
  )
  return screen.findByRole('dialog')
}

/** Press Delete property on `key`'s sheet, which asks to confirm. */
async function pressDelete(user: User, key: string): Promise<void> {
  const sheet = await openSheet(user, key)
  await user.click(within(sheet).getByRole('button', { name: t('propertiesView.deleteAction') }))
}

/** Press Copy to another space… on `key`'s sheet, which opens the space menu. */
async function pressCopy(user: User, key: string): Promise<void> {
  const sheet = await openSheet(user, key)
  await user.click(within(sheet).getByRole('button', { name: t('propertiesView.copyAction') }))
}

beforeEach(() => {
  vi.clearAllMocks()
  useSpaceStore.setState({ currentSpaceId: PERSONAL.id, availableSpaces: [PERSONAL] })
})

describe('PropertyDefinitionsList', () => {
  it('renders property definitions list', async () => {
    stubDefs(
      pageOf([
        makePropDef('status', 'select', '["open","closed"]'),
        makePropDef('priority', 'number'),
        makePropDef('due', 'date'),
      ]),
    )

    render(<PropertyDefinitionsList />)

    expect(await screen.findByText('Status')).toBeInTheDocument()
    expect(screen.getByText('Priority')).toBeInTheDocument()
    expect(screen.getByText('Due')).toBeInTheDocument()
  })

  // Every space block carries `is_space`, the app's bookkeeping.
  it('hides the internal is_space definition', async () => {
    stubDefs(pageOf([makeBuiltinDef('is_space', 'select', '["true"]'), makePropDef('status')]))

    render(<PropertyDefinitionsList />)

    expect(await screen.findByText('Status')).toBeInTheDocument()
    expect(screen.queryByText('Is Space')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: t('propertiesView.editLabel', { key: 'Is Space' }) }),
    ).not.toBeInTheDocument()
  })

  it('typing is_space keeps Create disabled and says the key exists', async () => {
    const user = userEvent.setup()
    stubDefs(pageOf([makeBuiltinDef('is_space', 'select', '["true"]'), makePropDef('status')]))

    render(<PropertyDefinitionsList />)
    await screen.findByText('Status')

    const name = screen.getByLabelText(t('propertiesView.createKey'))
    await user.type(name, 'is_space')

    expect(screen.getByRole('button', { name: t('propertiesView.create') })).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent(t('propertiesView.duplicateKey'))
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(name).toHaveAccessibleDescription(t('propertiesView.duplicateKey'))
  })

  it('creates a name with spaces as a key with hyphens, and refuses other signs as they are typed', async () => {
    const user = userEvent.setup()
    stubDefs(pageOf([makePropDef('reading_time')]))
    render(<PropertyDefinitionsList />)
    await screen.findByText('Reading Time')
    stubInvoke({ create_property_def: () => withOps(makePropDef('Read-by')) })

    const name = screen.getByLabelText(t('propertiesView.createKey'))
    const create = screen.getByRole('button', { name: t('propertiesView.create') })
    await user.type(name, 'Reading time')
    expect(name).toHaveAccessibleDescription(t('propertiesView.duplicateKey'))

    await user.clear(name)
    await user.type(name, 'Größe')
    expect(name).toHaveAccessibleDescription(t('propertiesView.keySigns'))
    expect(name).toBeInvalid()
    expect(create).toBeDisabled()

    await user.clear(name)
    await user.type(name, 'Read by')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.click(create)
    await waitFor(() =>
      expect(mockedInvoke).toHaveBeenCalledWith(
        'create_property_def',
        expect.objectContaining({ key: 'Read-by' }),
      ),
    )
  })

  it('declares a name beyond a to z that a block of the space holds, as it spells it', async () => {
    const user = userEvent.setup()
    seedBlocks()
    const held = { value_text: '5', value_num: null, value_date: null, value_ref: null }
    properties.get(SEED_IDS.BLOCK_MTG_1)?.set('Größe', { key: 'Größe', ...held, value_bool: null })
    mockedInvoke.mockImplementation(async (cmd, args) => dispatch(cmd, args))
    render(<PropertyDefinitionsList />)
    await screen.findByText('Context')

    await user.type(screen.getByLabelText(t('propertiesView.createKey')), 'Gro\u0308ße')
    await user.click(screen.getByRole('button', { name: t('propertiesView.create') }))

    expect(await screen.findByText('Größe')).toBeInTheDocument()
    expect(spacePropertyDefs(SEED_IDS.SPACE_PERSONAL).has('Größe')).toBe(true)
  })

  it('shows loading state initially', () => {
    stubInvoke({ list_property_defs: () => new Promise<never>(() => {}) })

    const { container } = render(<PropertyDefinitionsList />)

    const skeletons = container.querySelectorAll('[data-slot="skeleton"]')
    expect(skeletons.length).toBe(3)
  })

  it('shows empty state when no definitions', async () => {
    stubDefs(pageOf([]))

    render(<PropertyDefinitionsList />)

    expect(await screen.findByText('No properties yet')).toBeInTheDocument()
  })

  it('search filters definitions by key', async () => {
    const user = userEvent.setup()
    stubDefs(
      pageOf([
        makePropDef('status', 'select'),
        makePropDef('priority', 'number'),
        makePropDef('due-date', 'date'),
      ]),
    )

    render(<PropertyDefinitionsList />)

    expect(await screen.findByText('Status')).toBeInTheDocument()
    expect(screen.getByText('Priority')).toBeInTheDocument()
    expect(screen.getByText('Due Date')).toBeInTheDocument()

    const searchInput = screen.getByPlaceholderText('Search properties...')
    await user.type(searchInput, 'pri')

    expect(screen.getByText('Priority')).toBeInTheDocument()
    expect(screen.queryByText('Status')).not.toBeInTheDocument()
    expect(screen.queryByText('Due Date')).not.toBeInTheDocument()
  })

  it('search finds a built-in by the name the app’s language gives it', async () => {
    const english = t('propertiesView.builtinName.dueDate')
    i18n.addResource('en', 'translation', 'propertiesView.builtinName.dueDate', 'Fälligkeitsdatum')
    try {
      const user = userEvent.setup()
      stubDefs(pageOf([makePropDef('due_date', 'date'), makePropDef('effort', 'number')]))
      render(<PropertyDefinitionsList />)
      expect(await screen.findByText('Effort')).toBeInTheDocument()
      await user.type(screen.getByPlaceholderText('Search properties...'), 'fällig')
      expect(screen.getByText('Fälligkeitsdatum')).toBeInTheDocument()
      expect(screen.queryByText('Effort')).not.toBeInTheDocument()
    } finally {
      i18n.addResource('en', 'translation', 'propertiesView.builtinName.dueDate', english)
    }
  })

  // Unicode-aware fold via `matchesSearchFolded`.
  it('search matches accented property key via diacritic fold', async () => {
    const user = userEvent.setup()
    stubDefs(pageOf([makePropDef('café-visits', 'number'), makePropDef('priority', 'number')]))

    render(<PropertyDefinitionsList />)

    // `formatPropertyName` renders `café-visits` as `Café Visits`.
    await screen.findByText('Café Visits')
    const searchInput = screen.getByPlaceholderText('Search properties...')
    await user.type(searchInput, 'cafe')

    expect(screen.getByText('Café Visits')).toBeInTheDocument()
    expect(screen.queryByText('Priority')).not.toBeInTheDocument()
  })

  it('create button creates a new definition', async () => {
    const user = userEvent.setup()
    stubDefs(pageOf([]))

    render(<PropertyDefinitionsList />)

    await waitFor(() => {
      expect(screen.getByText('No properties yet')).toBeInTheDocument()
    })

    stubInvoke({ create_property_def: () => withOps(makePropDef('my-prop', 'text')) })

    const keyInput = screen.getByPlaceholderText('Property key')
    await user.type(keyInput, 'my-prop')

    const createBtn = screen.getByRole('button', { name: /Create/i })
    await user.click(createBtn)

    expect(await screen.findByText('My Prop')).toBeInTheDocument()

    expect(mockedInvoke).toHaveBeenCalledWith('create_property_def', {
      spaceId: PERSONAL.id,
      key: 'my-prop',
      valueType: 'text',
      options: null,
      multiple: null,
      description: null,
    })

    expect(keyInput).toHaveValue('')
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('Property created')
  })

  it('creates only once the list is in, which would otherwise drop the new definition', async () => {
    const user = userEvent.setup()
    let answer: (page: PageResponse<PropertyDefinition>) => void = () => {}
    stubInvoke({
      list_property_defs: () =>
        new Promise<PageResponse<PropertyDefinition>>((resolve) => {
          answer = resolve
        }),
    })
    render(<PropertyDefinitionsList />)
    await user.type(screen.getByPlaceholderText('Property key'), 'my-prop')
    const create = screen.getByRole('button', { name: t('propertiesView.create') })
    expect(create).toBeDisabled()

    act(() => answer(pageOf([])))
    await waitFor(() => expect(create).toBeEnabled())
  })

  // The backend refuses a select definition without options.
  it('a select definition is created only with its options', async () => {
    const user = userEvent.setup()
    stubDefs(pageOf([]))

    render(<PropertyDefinitionsList />)

    await waitFor(() => {
      expect(screen.getByText('No properties yet')).toBeInTheDocument()
    })

    stubInvoke({
      create_property_def: () => withOps(makePropDef('size', 'select', '["small","large"]')),
    })

    await user.type(screen.getByPlaceholderText('Property key'), 'size')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Type' }), 'select')
    const createBtn = screen.getByRole('button', { name: /Create/i })
    expect(createBtn).toBeDisabled()

    await user.type(
      screen.getByRole('textbox', { name: 'Options, comma-separated' }),
      'small, ,large',
    )
    await user.click(createBtn)

    expect(await screen.findByText('Size')).toBeInTheDocument()
    expect(mockedInvoke).toHaveBeenCalledWith('create_property_def', {
      spaceId: PERSONAL.id,
      key: 'size',
      valueType: 'select',
      options: '["small","large"]',
      multiple: null,
      description: null,
    })
  })

  // A boolean key is declarable here too, not only from a page's Properties table.
  it('creates a boolean definition', async () => {
    const user = userEvent.setup()
    seedBlocks()
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
    render(<PropertyDefinitionsList />)
    await user.type(await screen.findByPlaceholderText('Property key'), 'billable')

    await user.selectOptions(screen.getByRole('combobox', { name: 'Type' }), 'boolean')
    await user.click(screen.getByRole('button', { name: /Create/i }))

    await waitFor(() => {
      expect(spacePropertyDefs(PERSONAL.id).get('billable')?.['value_type']).toBe('boolean')
    })
  })

  // A list property is declared with its item type and the flag.
  it('creates a definition that holds several values, and lists its type as such', async () => {
    const user = userEvent.setup()
    seedBlocks()
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
    render(<PropertyDefinitionsList />)
    await user.type(await screen.findByPlaceholderText('Property key'), 'authors')
    const several = screen.getByRole('checkbox', { name: t('properties.holdsSeveralValues') })

    await user.click(several)
    await user.click(screen.getByRole('button', { name: /Create/i }))

    await waitFor(() => {
      expect(spacePropertyDefs(PERSONAL.id).get('authors')?.['multiple']).toBe(true)
    })
    expect(spacePropertyDefs(PERSONAL.id).get('authors')?.['value_type']).toBe('text')
    const row = (await screen.findByText('Authors')).closest('li') as HTMLElement
    expect(within(row).getByText(t('properties.severalValuesType', { type: 'text' }))).toBeVisible()
    expect(several).not.toBeChecked()
  })

  it('offers no several values for a boolean, and declares it holding one', async () => {
    const user = userEvent.setup()
    seedBlocks()
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
    render(<PropertyDefinitionsList />)
    await user.type(await screen.findByPlaceholderText('Property key'), 'billable')
    await user.click(screen.getByRole('checkbox', { name: t('properties.holdsSeveralValues') }))

    await user.selectOptions(screen.getByRole('combobox', { name: 'Type' }), 'boolean')
    expect(
      screen.queryByRole('checkbox', { name: t('properties.holdsSeveralValues') }),
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Create/i }))

    await waitFor(() => {
      expect(spacePropertyDefs(PERSONAL.id).get('billable')?.['value_type']).toBe('boolean')
    })
    expect(spacePropertyDefs(PERSONAL.id).get('billable')?.['multiple']).toBeUndefined()
  })

  it('delete button shows confirmation dialog', async () => {
    const user = userEvent.setup()
    stubDefs(pageOf([makePropDef('to-delete', 'text')]))

    render(<PropertyDefinitionsList />)

    expect(await screen.findByText('To Delete')).toBeInTheDocument()

    await pressDelete(user, 'to-delete')

    expect(await screen.findByText('Delete the property “To Delete”?')).toBeInTheDocument()
    expect(screen.getByText(t('propertiesView.deleteDesc'))).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Cancel/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Delete/i })).toBeInTheDocument()
  })

  it('styles the delete confirm as a plain action: Undo brings the definition back', async () => {
    const user = userEvent.setup()
    stubDefs(pageOf([makePropDef('to-delete', 'text')]))

    render(<PropertyDefinitionsList />)

    await pressDelete(user, 'to-delete')

    const confirmBtn = await screen.findByRole('button', { name: t('property.delete') })
    expect(confirmBtn).not.toHaveClass('bg-destructive')
  })

  it('confirming delete removes the definition', async () => {
    const user = userEvent.setup()
    stubDefs(pageOf([makePropDef('to-delete', 'text')]))

    render(<PropertyDefinitionsList />)

    expect(await screen.findByText('To Delete')).toBeInTheDocument()

    stubInvoke({ delete_property_def: () => withOps(makePropDef('to-delete', 'text')) })

    await pressDelete(user, 'to-delete')

    const confirmBtn = await screen.findByRole('button', { name: t('property.delete') })
    await user.click(confirmBtn)

    await waitFor(() => {
      expect(screen.queryByText('To Delete')).not.toBeInTheDocument()
    })

    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('Property deleted')
  })

  it("a select property's sheet lists its options; another type's lists none", async () => {
    const user = userEvent.setup()
    stubDefs(
      pageOf([
        makePropDef('status', 'select', '["open","closed"]'),
        makePropDef('priority', 'number'),
      ]),
    )

    render(<PropertyDefinitionsList />)

    let sheet = await openSheet(user, 'status')
    expect(
      within(sheet).getByRole('button', { name: t('properties.renameOption', { option: 'open' }) }),
    ).toBeInTheDocument()
    await user.click(within(sheet).getByRole('button', { name: t('action.cancel') }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    sheet = await openSheet(user, 'priority')
    expect(within(sheet).queryByText(t('propertiesView.optionsLabel'))).not.toBeInTheDocument()
  })

  // ---------------------------------------------------------------------------
  // Error path tests
  // ---------------------------------------------------------------------------

  it('reports a failed definitions load once, in the inline alert and not as a toast', async () => {
    stubInvoke({ list_property_defs: () => Promise.reject(new Error('DB error')) })

    render(<PropertyDefinitionsList />)

    expect(await screen.findByTestId('list-error-state')).toHaveTextContent(
      t('property.loadFailed'),
    )
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
  })

  it('shows toast error when creating a definition fails', async () => {
    const user = userEvent.setup()
    stubDefs(pageOf([])) // initial load

    render(<PropertyDefinitionsList />)

    await waitFor(() => {
      expect(screen.getByText('No properties yet')).toBeInTheDocument()
    })

    stubInvoke({ create_property_def: () => Promise.reject(new Error('Duplicate key')) })

    const keyInput = screen.getByPlaceholderText('Property key')
    await user.type(keyInput, 'my-prop')

    const createBtn = screen.getByRole('button', { name: /Create/i })
    await user.click(createBtn)

    // See loading test above.
    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
        expect.stringContaining('Failed to create the property'),
      )
    })
    // The definition should NOT appear in the list
    expect(screen.queryByText('My Prop')).not.toBeInTheDocument()
  })

  // Settings -> Properties is the entry point the issue calls "the
  // direct one": type `year`, pick `number`, done. The backend now refuses
  // when the space already holds `year` values that `number` would reject,
  // and the reason has to reach the user — the offending blocks are anywhere
  // in the space, so "Failed to create the property" leaves nothing to
  // act on. Note the rejection is the AppError OBJECT (what `unwrap` throws),
  // not an `Error`; the test above pins that a transport `Error` still gets
  // the generic toast, so this cannot pass by showing every thrown message.
  it("shows the backend's reason when a definition would trap existing values", async () => {
    const user = userEvent.setup()
    stubDefs(pageOf([])) // initial load

    render(<PropertyDefinitionsList />)

    await waitFor(() => {
      expect(screen.getByText('No properties yet')).toBeInTheDocument()
    })

    const trapped: AppError = {
      kind: 'validation',
      code: null,
      message:
        "cannot declare property 'year' as 'number': 1 value(s) already stored under this key " +
        'would be rejected by that type (1 stored as text).',
    }
    stubInvoke({ create_property_def: () => Promise.reject(trapped) })

    await user.type(screen.getByPlaceholderText('Property key'), 'year')
    await user.click(screen.getByRole('button', { name: /Create/i }))

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
        expect.stringContaining("cannot declare property 'year' as 'number'"),
      )
    })
    expect(vi.mocked(toast.error)).not.toHaveBeenCalledWith(
      expect.stringContaining('Failed to create the property'),
    )
    expect(screen.queryByText('Year')).not.toBeInTheDocument()
  })

  it('shows toast error when deleting a definition fails and keeps item', async () => {
    const user = userEvent.setup()
    stubDefs(pageOf([makePropDef('to-delete', 'text')])) // initial load

    render(<PropertyDefinitionsList />)

    expect(await screen.findByText('To Delete')).toBeInTheDocument()

    stubInvoke({ delete_property_def: () => Promise.reject(new Error('Not found')) })

    await pressDelete(user, 'to-delete')

    const confirmBtn = await screen.findByRole('button', { name: t('property.delete') })
    await user.click(confirmBtn)

    // See loading test above.
    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
        expect.stringContaining('Failed to delete the property'),
      )
    })
    // The definition should still be in the list
    expect(screen.getByText('To Delete')).toBeInTheDocument()
  })

  // A definition a block still uses is refused; the user is told why.
  it("shows the backend's reason when a definition in use is not deleted", async () => {
    const user = userEvent.setup()
    stubDefs(pageOf([makePropDef('project', 'text')]))

    render(<PropertyDefinitionsList />)

    expect(await screen.findByText('Project')).toBeInTheDocument()

    const inUse: AppError = {
      kind: 'validation',
      code: null,
      message:
        "Can't delete 'project': 2 block(s) still use it. Remove the property from them first.",
    }
    stubInvoke({ delete_property_def: () => Promise.reject(inUse) })

    await pressDelete(user, 'project')
    await user.click(await screen.findByRole('button', { name: t('property.delete') }))

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(inUse.message)
    })
    expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Project')).toBeInTheDocument()
  })

  it('shows toast error when saving options fails', async () => {
    const user = userEvent.setup()
    stubDefs(pageOf([makePropDef('status', 'select', '["open","closed"]')])) // initial load

    render(<PropertyDefinitionsList />)

    await openSheet(user, 'status')

    stubInvoke({
      update_property_def_options: () => Promise.reject(new Error('backend down')),
    })

    await user.click(
      await screen.findByRole('button', {
        name: t('pageProperty.removeOptionLabel', { option: 'closed' }),
      }),
    )
    await user.click(screen.getByRole('button', { name: t('action.save') }))

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('property.errorUpdate'))
    })
    // A failed save keeps the sheet open on the draft.
    expect(
      screen.queryByRole('button', {
        name: t('pageProperty.removeOptionLabel', { option: 'closed' }),
      }),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Status' })).toBeInTheDocument()
  })

  it('has no a11y violations', async () => {
    stubDefs(
      pageOf([
        makePropDef('status', 'select', '["open","closed"]'),
        makePropDef('priority', 'number'),
      ]),
    )

    const { container } = render(<PropertyDefinitionsList />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('includes ref type in the create-property type dropdown', async () => {
    stubDefs(pageOf([]))

    render(<PropertyDefinitionsList />)

    await waitFor(() => {
      // Paginated wrapper threads `cursor` + `limit` (both null
      // when omitted) through the IPC layer.
      expect(mockedInvoke).toHaveBeenCalledWith('list_property_defs', {
        spaceId: PERSONAL.id,
        cursor: null,
        limit: null,
      })
    })

    // The mock renders a native <select> for the type selector
    const typeSelects = screen.getAllByRole('combobox')
    const typeSelect = typeSelects.find((el) => el.getAttribute('aria-label') === 'Type') as
      | HTMLSelectElement
      | undefined
    expect(typeSelect).toBeDefined()
    const optionValues = Array.from(typeSelect?.options ?? []).map((o) => o.value)
    expect(optionValues).toContain('ref')
    // A `url` definition is declarable from Settings too, not only
    // from the page property table's Add-property popover.
    expect(optionValues).toContain('url')
    // And a date-and-time definition.
    expect(optionValues).toContain('datetime')
  })

  it('shows a lock on a built-in and offers no edit or delete for it', async () => {
    stubDefs(
      pageOf([
        makeBuiltinDef('priority', 'select', '["1","2","3"]'),
        makeBuiltinDef('repeat', 'text'),
        makePropDef('custom-field', 'select', '["a","b"]'),
      ]),
    )

    render(<PropertyDefinitionsList />)
    await unfoldBuiltins(userEvent.setup())

    expect(await screen.findByText('Priority')).toBeInTheDocument()
    for (const key of ['priority', 'repeat']) {
      const lock = screen.getByTestId(`builtin-lock-${key}`)
      expect(lock).toHaveTextContent(t('propertiesView.builtIn'))
      expect(
        screen.queryByRole('button', {
          name: t('propertiesView.editLabel', { key: formatPropertyName(key, t) }),
        }),
      ).not.toBeInTheDocument()
    }
    expect(screen.queryByTestId('builtin-lock-custom-field')).not.toBeInTheDocument()
    // The one row that opens a sheet is the user's select.
    expect(screen.getAllByRole('button', { name: /^Edit property / })).toHaveLength(1)
    expect(
      screen.getByRole('button', {
        name: t('propertiesView.editLabel', { key: 'Custom Field' }),
      }),
    ).toBeInTheDocument()
  })

  it("folds the built-in ones under the space's own, and a search finds both", async () => {
    const user = userEvent.setup()
    stubDefs(pageOf([makeBuiltinDef('priority', 'select', '["1"]'), makePropDef('print-run')]))
    const names = () => screen.getAllByRole('listitem').map((row) => row.textContent)

    render(<PropertyDefinitionsList />)

    expect(await screen.findByText('Print Run')).toBeInTheDocument()
    expect(names()).toHaveLength(1)
    await user.click(screen.getByTestId('properties-builtin-toggle'))
    expect(names()).toEqual([
      expect.stringContaining('Print Run'),
      expect.stringContaining('Priority'),
    ])
    await user.click(screen.getByTestId('properties-builtin-toggle'))
    expect(names()).toHaveLength(1)

    await user.type(screen.getByRole('textbox', { name: t('propertiesView.search') }), 'pri')

    expect(names()).toHaveLength(2)
    expect(screen.queryByTestId('properties-builtin-toggle')).not.toBeInTheDocument()
  })

  it('lists built-in ones alone under their heading, which says whether they show', async () => {
    const user = userEvent.setup()
    stubDefs(pageOf([makeBuiltinDef('priority', 'select', '["1"]')]))
    render(<PropertyDefinitionsList />)
    const heading = await screen.findByTestId('properties-builtin-toggle')
    expect(heading).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryAllByRole('list')).toHaveLength(0)
    await user.click(heading)
    expect(heading).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getAllByRole('list')).toHaveLength(1)
  })

  it('has no line for what a property is for where nothing says it', async () => {
    stubDefs(pageOf([makePropDef('status')]))
    render(<PropertyDefinitionsList />)
    const name = t('propertiesView.editLabel', { key: 'Status' })
    expect(await screen.findByRole('button', { name })).not.toHaveAttribute('aria-describedby')
    expect(within(screen.getByRole('listitem')).queryByRole('paragraph')).toBeNull()
  })

  it('has no a11y violations with built-ins locked', async () => {
    stubDefs(
      pageOf([
        makeBuiltinDef('todo_state', 'select', '["TODO","DOING","DONE","CANCELLED"]'),
        makeBuiltinDef('priority', 'select', '["1","2","3"]'),
        makePropDef('status', 'select', '["open","closed"]'),
      ]),
    )

    const { container } = render(<PropertyDefinitionsList />)
    await unfoldBuiltins(userEvent.setup())

    await screen.findByTestId('builtin-lock-priority')
    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('search clear button clears the filter', async () => {
    const user = userEvent.setup()
    stubDefs(pageOf([makePropDef('status', 'select'), makePropDef('priority', 'number')]))

    render(<PropertyDefinitionsList />)

    expect(await screen.findByText('Status')).toBeInTheDocument()

    const searchInput = screen.getByPlaceholderText('Search properties...')
    await user.type(searchInput, 'pri')

    expect(screen.queryByText('Status')).not.toBeInTheDocument()
    expect(screen.getByText('Priority')).toBeInTheDocument()

    const clearBtn = screen.getByRole('button', { name: /Clear search/i })
    await user.click(clearBtn)

    expect(searchInput).toHaveValue('')
    expect(screen.getByText('Status')).toBeInTheDocument()
    expect(screen.getByText('Priority')).toBeInTheDocument()
  })

  it('shows empty state when filter matches nothing', async () => {
    const user = userEvent.setup()
    stubDefs(pageOf([makePropDef('status', 'select'), makePropDef('priority', 'number')]))

    render(<PropertyDefinitionsList />)

    expect(await screen.findByText('Status')).toBeInTheDocument()

    const searchInput = screen.getByPlaceholderText('Search properties...')
    await user.type(searchInput, 'zzzznonexistent')

    expect(screen.queryByText('Status')).not.toBeInTheDocument()
    expect(screen.queryByText('Priority')).not.toBeInTheDocument()
    expect(screen.getByText('No properties match your search')).toBeInTheDocument()
  })

  it("a user property's row is one button that shows its name and names the property", async () => {
    stubDefs(pageOf([makePropDef('my-prop', 'text')]))

    render(<PropertyDefinitionsList />)

    const row = await screen.findByRole('button', {
      name: t('propertiesView.editLabel', { key: 'My Prop' }),
    })
    expect(row).toHaveTextContent('My Prop')
    // Shown at rest, not only on hover.
    expect(row.className).not.toMatch(/(^|\s)opacity-0(\s|$)/)
  })

  // Explain WHY the todo_state cycle is fixed via an ⓘ on the todo_state row
  // only; it opens on a tap, so a phone user can read it.
  describe('todo_state cycle help', () => {
    it('opens the task cycle explanation from the ⓘ on the todo_state row', async () => {
      const user = userEvent.setup()
      stubDefs(
        pageOf([makeBuiltinDef('todo_state', 'select', '["TODO","DOING","DONE","CANCELLED"]')]),
      )

      const { container } = render(<PropertyDefinitionsList />)

      await unfoldBuiltins(user)
      await user.click(screen.getByRole('button', { name: t('propertiesView.taskCycleHelpLabel') }))
      expect(
        await screen.findByRole('dialog', { name: t('propertiesView.taskCycleHelpLabel') }),
      ).toHaveTextContent(t('propertiesView.taskCycleHelpContent', { keys: 'Ctrl+Enter' }))
      expect(await axe(container)).toHaveNoViolations()
    })

    it('does NOT render the ⓘ on non-todo_state rows', async () => {
      stubDefs(
        pageOf([
          makeBuiltinDef('priority', 'select', '["1","2","3"]'),
          makePropDef('effort', 'select', '["15m","30m","1h"]'),
          makePropDef('custom-field', 'text'),
        ]),
      )

      render(<PropertyDefinitionsList />)
      await unfoldBuiltins(userEvent.setup())

      await screen.findByText('Priority')
      expect(screen.queryByTestId('todo-state-cycle-help')).not.toBeInTheDocument()
    })
  })

  // ── The property sheet, labelled for screen-reader users ─────
  describe('property sheet', () => {
    it("is labelled with the property's name", async () => {
      const user = userEvent.setup()
      stubDefs(pageOf([makePropDef('status', 'select', '["open","closed"]')]))

      render(<PropertyDefinitionsList />)

      expect(await openSheet(user, 'status')).toHaveAccessibleName('Status')
    })

    it('axe is clean with the sheet open', async () => {
      const user = userEvent.setup()
      stubDefs(pageOf([makePropDef('status', 'select', '["open","closed"]')]))

      render(<PropertyDefinitionsList />)

      const sheet = await openSheet(user, 'status')
      expect(await axe(sheet)).toHaveNoViolations()
    })
  })

  // ── #5841: definitions are per space ─────
  describe('per-space definitions', () => {
    const spacePicker = () =>
      screen.getByRole('combobox', { name: t('propertiesView.definitionsIn') })

    /** The mock backend, with a Work space declaring `budget` as a number. */
    function seedTwoSpaces(): void {
      seedBlocks()
      spacePropertyDefs(WORK.id).set('budget', {
        key: 'budget',
        value_type: 'number',
        options: null,
        created_at: '2026-01-01T00:00:00.000Z',
      })
      useSpaceStore.setState({ currentSpaceId: PERSONAL.id, availableSpaces: [PERSONAL, WORK] })
      mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
    }

    it("lists the active space's definitions, and another space's once picked", async () => {
      const user = userEvent.setup()
      seedTwoSpaces()

      render(<PropertyDefinitionsList />)

      expect(await screen.findByText('Context')).toBeInTheDocument()
      expect(spacePicker()).toHaveValue(PERSONAL.id)
      expect(screen.queryByText('Budget')).not.toBeInTheDocument()

      await user.selectOptions(spacePicker(), WORK.id)

      expect(await screen.findByText('Budget')).toBeInTheDocument()
      expect(screen.queryByText('Context')).not.toBeInTheDocument()
      expect(mockedInvoke).toHaveBeenCalledWith('list_property_defs', {
        spaceId: WORK.id,
        cursor: null,
        limit: null,
      })
    })

    it('creates a definition in the picked space only', async () => {
      const user = userEvent.setup()
      seedTwoSpaces()
      render(<PropertyDefinitionsList />)
      await screen.findByText('Context')
      await user.selectOptions(spacePicker(), WORK.id)
      await screen.findByText('Budget')

      await user.type(screen.getByPlaceholderText('Property key'), 'estimate')
      await user.click(screen.getByRole('button', { name: /Create/i }))

      await waitFor(() => {
        expect(spacePropertyDefs(WORK.id).get('estimate')?.['value_type']).toBe('text')
      })
      expect(spacePropertyDefs(PERSONAL.id).has('estimate')).toBe(false)
    })

    it('copies a user definition, its description included, to another space, where it then lists', async () => {
      const user = userEvent.setup()
      seedTwoSpaces()
      await dispatch('set_property_def_description', {
        spaceId: PERSONAL.id,
        key: 'project',
        description: 'Which project it belongs to',
      })
      render(<PropertyDefinitionsList />)
      await pressCopy(user, 'project')
      await user.click(await screen.findByRole('button', { name: WORK.name }))

      await waitFor(() => {
        expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
          t('propertiesView.copiedToSpace', { key: 'project', space: WORK.name }),
          expect.anything(),
        )
      })
      // The sheet stays open on the copied property.
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(mockedInvoke).toHaveBeenCalledWith('create_property_def', {
        spaceId: WORK.id,
        key: 'project',
        valueType: 'select',
        options: '["alpha","beta","gamma"]',
        multiple: null,
        description: 'Which project it belongs to',
      })
      expect(spacePropertyDefs(WORK.id).get('project')?.['description']).toBe(
        'Which project it belongs to',
      )
      await user.selectOptions(spacePicker(), WORK.id)
      expect(await screen.findByText('Project')).toBeInTheDocument()
    })

    it("keeps the other space's differing definition and says so", async () => {
      const user = userEvent.setup()
      seedTwoSpaces()
      spacePropertyDefs(WORK.id).set('project', {
        key: 'project',
        value_type: 'text',
        options: null,
        created_at: '2026-01-01T00:00:00.000Z',
      })
      render(<PropertyDefinitionsList />)
      await pressCopy(user, 'project')
      await user.click(await screen.findByRole('button', { name: WORK.name }))

      await waitFor(() => {
        expect(vi.mocked(toast.warning)).toHaveBeenCalledWith(
          t('propertiesView.copyKeptExisting', { key: 'project', space: WORK.name, type: 'text' }),
        )
      })
      expect(vi.mocked(toast.success)).not.toHaveBeenCalled()
      expect(spacePropertyDefs(WORK.id).get('project')?.['value_type']).toBe('text')
    })

    it("shows the backend's reason when the copy is refused", async () => {
      const user = userEvent.setup()
      useSpaceStore.setState({ currentSpaceId: PERSONAL.id, availableSpaces: [PERSONAL, WORK] })
      const refusal: AppError = {
        kind: 'validation',
        message: "cannot declare property 'year' as 'number': 1 value(s) already stored",
      }
      stubInvoke({
        list_property_defs: () => pageOf([makePropDef('year', 'number')]),
        create_property_def: () => Promise.reject(refusal),
      })
      render(<PropertyDefinitionsList />)
      await pressCopy(user, 'year')
      await user.click(await screen.findByRole('button', { name: WORK.name }))

      await waitFor(() => {
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith(refusal.message)
      })
    })

    it('offers no copy when there is no other space, nor on a built-in', async () => {
      const user = userEvent.setup()
      stubDefs(pageOf([makePropDef('project'), makeBuiltinDef('priority', 'select', '["1"]')]))
      render(<PropertyDefinitionsList />)
      await unfoldBuiltins(user)
      await screen.findByText('Priority')
      // A built-in opens no sheet at all.
      expect(
        screen.queryByRole('button', { name: t('propertiesView.editLabel', { key: 'Priority' }) }),
      ).not.toBeInTheDocument()

      const sheet = await openSheet(user, 'project')
      expect(
        within(sheet).queryByRole('button', { name: t('propertiesView.copyAction') }),
      ).not.toBeInTheDocument()
    })

    it('has no a11y violations with the copy menu open', async () => {
      const user = userEvent.setup()
      seedTwoSpaces()
      const { container } = render(<PropertyDefinitionsList />)
      await pressCopy(user, 'project')
      await screen.findByRole('button', { name: WORK.name })
      // The menu is named, and its list does not say the name again.
      const name = t('propertiesView.copyToSpaceMenuLabel', { key: 'Project' })
      expect(screen.getAllByLabelText(name)).toEqual([screen.getByRole('dialog', { name })])

      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // ── #5841 S0: per-space usage count ─────
  describe('usage count', () => {
    const usageBadge = (key: string) => screen.queryByTestId(`property-usage-${key}`)
    const MTG_1 = '0000000000000000000B10CK17'

    /** The mock backend: Personal's `context` and `project` are each on two blocks. */
    function seedMock(): void {
      seedBlocks()
      mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
    }

    it("shows each definition's live usage count", async () => {
      seedMock()
      const { container } = render(<PropertyDefinitionsList />)

      await waitFor(() => {
        expect(usageBadge('context')).toHaveTextContent('2 uses')
      })
      expect(usageBadge('reviewer')).toHaveTextContent('0 uses')
      await waitFor(async () => {
        expect(await axe(container)).toHaveNoViolations()
      })
    })

    // `delete_property_def` refuses it (#8050 J6-26).
    it('says how many blocks have a property instead of asking to delete it, and offers the merge', async () => {
      const user = userEvent.setup()
      seedMock()
      render(<PropertyDefinitionsList />)
      await waitFor(() => {
        expect(usageBadge('context')).toHaveTextContent('2 uses')
      })
      await pressDelete(user, 'context')

      const dialog = await screen.findByRole('dialog', {
        name: t('propertiesView.inUseTitle', { name: 'Context' }),
      })
      expect(dialog).toHaveTextContent(t('propertiesView.inUseDescription', { count: 2 }))
      expect(dialog).toHaveTextContent(t('propertiesView.inUseTrashNote'))
      expect(within(dialog).queryByRole('button', { name: /delete/i })).not.toBeInTheDocument()
      expect(await axe(dialog)).toHaveNoViolations()
      await user.click(
        within(dialog).getByRole('button', { name: t('propertiesView.mergeAction') }),
      )
      expect(
        await screen.findByRole('dialog', {
          name: t('propertiesView.mergeTitle', { key: 'context' }),
        }),
      ).toBeInTheDocument()
    })

    it('counts a trashed block out once the list is opened again', async () => {
      seedMock()
      await dispatch('delete_block', { blockId: MTG_1 })

      render(<PropertyDefinitionsList />)

      await waitFor(() => {
        expect(usageBadge('context')).toHaveTextContent('1 use')
      })
    })

    it('reads the counts again each time the list is opened', async () => {
      seedMock()
      const first = render(<PropertyDefinitionsList />)
      await waitFor(() => {
        expect(usageBadge('context')).toHaveTextContent('2 uses')
      })
      first.unmount()
      await dispatch('delete_block', { blockId: MTG_1 })

      render(<PropertyDefinitionsList />)

      await waitFor(() => {
        expect(usageBadge('context')).toHaveTextContent('1 use')
      })
    })

    it('shows no count, not 0, while the counts load', async () => {
      seedMock()
      mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) =>
        cmd === 'count_property_usage' ? new Promise<never>(() => {}) : dispatch(cmd, args),
      )

      render(<PropertyDefinitionsList />)

      expect(await screen.findByText('Reviewer')).toBeInTheDocument()
      expect(usageBadge('reviewer')).not.toBeInTheDocument()
      expect(screen.queryByText('0 uses')).not.toBeInTheDocument()
    })

    it('a failed count load shows no count and only warns', async () => {
      const warn = vi.spyOn(logger, 'warn')
      stubInvoke({
        list_property_defs: () => pageOf([makePropDef('stage')]),
        count_property_usage: () => Promise.reject(new Error('DB error')),
      })

      render(<PropertyDefinitionsList />)

      expect(await screen.findByText('Stage')).toBeInTheDocument()
      await waitFor(() => {
        expect(warn).toHaveBeenCalledWith(
          'PropertyDefinitionsList',
          'count_property_usage failed',
          { spaceId: PERSONAL.id },
          expect.any(Error),
        )
      })
      expect(usageBadge('stage')).not.toBeInTheDocument()
      expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
    })

    // Answer 6: delete counts trashed blocks, the badge does not.
    it('a refused delete beside a count of 0 says trashed blocks still use the key', async () => {
      const user = userEvent.setup()
      seedMock()
      await dispatch('create_property_def', {
        spaceId: PERSONAL.id,
        key: 'stage',
        valueType: 'text',
        options: null,
      })
      await dispatch('set_property', {
        blockId: MTG_1,
        key: 'stage',
        value: { value_text: 'draft' },
      })
      await dispatch('delete_block', { blockId: MTG_1 })
      render(<PropertyDefinitionsList />)
      await waitFor(() => {
        expect(usageBadge('stage')).toHaveTextContent('0 uses')
      })

      await pressDelete(user, 'stage')
      await user.click(await screen.findByRole('button', { name: t('property.delete') }))

      // The backend's own count stays, followed by why it differs from the badge.
      await waitFor(() => {
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
          "Can't delete 'stage': 1 block(s) still use it. Remove the property from them first. " +
            'Blocks in the Trash count too, until you permanently delete them.',
        )
      })
      expect(screen.getByText('Stage')).toBeInTheDocument()
    })

    it('counts a created definition, and a deleted one is gone with its count', async () => {
      const user = userEvent.setup()
      seedMock()
      render(<PropertyDefinitionsList />)
      await waitFor(() => {
        expect(usageBadge('reviewer')).toHaveTextContent('0 uses')
      })

      await user.type(screen.getByPlaceholderText('Property key'), 'estimate')
      await user.click(screen.getByRole('button', { name: /Create/i }))
      await waitFor(() => {
        expect(usageBadge('estimate')).toHaveTextContent('0 uses')
      })

      await pressDelete(user, 'reviewer')
      await user.click(await screen.findByRole('button', { name: t('property.delete') }))
      await waitFor(() => {
        expect(usageBadge('reviewer')).not.toBeInTheDocument()
      })
      expect(usageBadge('context')).toHaveTextContent('2 uses')
    })

    it("shows the picked space's counts", async () => {
      const user = userEvent.setup()
      seedMock()
      const workId = (await dispatch('create_space', { name: 'Work', accentColor: null })) as string
      // Work's `status` is on one page; Personal's, a default too, is on none.
      const workPage = (await dispatch('create_page_in_space', {
        parentId: null,
        content: 'Plan',
        spaceId: workId,
      })) as string
      await dispatch('set_property', {
        blockId: workPage,
        key: 'status',
        value: { value_text: 'active' },
      })
      useSpaceStore.setState({
        currentSpaceId: PERSONAL.id,
        availableSpaces: [PERSONAL, { id: workId, name: 'Work', accent_color: null }],
      })
      render(<PropertyDefinitionsList />)
      await waitFor(() => {
        expect(usageBadge('context')).toHaveTextContent('2 uses')
      })
      expect(usageBadge('status')).toHaveTextContent('0 uses')

      await user.selectOptions(
        screen.getByRole('combobox', { name: t('propertiesView.definitionsIn') }),
        workId,
      )

      await waitFor(() => {
        expect(usageBadge('status')).toHaveTextContent('1 use')
      })
      expect(usageBadge('context')).not.toBeInTheDocument()
    })
  })
})

// Every definition write is an op, so each one's toast offers Undo.
describe('Undo after a definition write', () => {
  /** Press Undo on the success toast that said `message`. */
  function pressToastUndo(message: string): void {
    const call = vi.mocked(toast.success).mock.calls.find(([shown]) => shown === message)
    const action = (call?.[1] as { action?: { label: string; onClick: () => void } } | undefined)
      ?.action
    expect(action?.label).toBe(t('action.undo'))
    action?.onClick()
  }

  /** The mock backend, with a second space to copy into. */
  function seedMock(): void {
    seedBlocks()
    useSpaceStore.setState({ currentSpaceId: PERSONAL.id, availableSpaces: [PERSONAL, WORK] })
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
  }

  it('brings a deleted definition back', async () => {
    const user = userEvent.setup()
    seedMock()
    render(<PropertyDefinitionsList />)
    await pressDelete(user, 'reviewer')
    await user.click(await screen.findByRole('button', { name: t('property.delete') }))
    await waitFor(() => {
      expect(screen.queryByText('Reviewer')).not.toBeInTheDocument()
    })

    pressToastUndo(t('propertiesView.deleted'))

    expect(await screen.findByText('Reviewer')).toBeInTheDocument()
    expect(spacePropertyDefs(PERSONAL.id).has('reviewer')).toBe(true)
  })

  it('withdraws a created definition', async () => {
    const user = userEvent.setup()
    seedMock()
    render(<PropertyDefinitionsList />)
    await user.type(await screen.findByPlaceholderText('Property key'), 'estimate')
    await user.click(screen.getByRole('button', { name: /Create/i }))
    expect(await screen.findByText('Estimate')).toBeInTheDocument()

    pressToastUndo(t('propertiesView.created'))

    await waitFor(() => {
      expect(screen.queryByText('Estimate')).not.toBeInTheDocument()
    })
    expect(spacePropertyDefs(PERSONAL.id).has('estimate')).toBe(false)
  })

  it('puts the old options back after an options edit', async () => {
    const user = userEvent.setup()
    seedMock()
    const before = spacePropertyDefs(PERSONAL.id).get('project')?.['options']
    render(<PropertyDefinitionsList />)
    await openSheet(user, 'project')
    await user.click(
      await screen.findByRole('button', {
        name: t('pageProperty.removeOptionLabel', { option: 'gamma' }),
      }),
    )
    await user.click(screen.getByRole('button', { name: t('action.save') }))
    await waitFor(() => {
      expect(spacePropertyDefs(PERSONAL.id).get('project')?.['options']).toBe('["alpha","beta"]')
    })

    pressToastUndo(t('propertiesView.optionsSaved'))

    await waitFor(() => {
      expect(spacePropertyDefs(PERSONAL.id).get('project')?.['options']).toBe(before)
    })
  })

  it('withdraws a copy from the other space', async () => {
    const user = userEvent.setup()
    seedMock()
    render(<PropertyDefinitionsList />)
    await pressCopy(user, 'project')
    await user.click(await screen.findByRole('button', { name: WORK.name }))
    await waitFor(() => {
      expect(spacePropertyDefs(WORK.id).has('project')).toBe(true)
    })

    pressToastUndo(t('propertiesView.copiedToSpace', { key: 'project', space: WORK.name }))

    await waitFor(() => {
      expect(spacePropertyDefs(WORK.id).has('project')).toBe(false)
    })
  })

  it('reports an Undo the backend refuses', async () => {
    const user = userEvent.setup()
    useUndoStore.setState({ viewStart: 0 })
    stubInvoke({
      list_property_defs: () => pageOf([makePropDef('to-delete', 'text')]),
      delete_property_def: () =>
        withOps({
          ...makePropDef('to-delete', 'text'),
          op_refs: [{ device_id: 'D', seq: 1 }],
        }),
      undo_ops: () => Promise.reject(new Error('already reversed')),
    })
    render(<PropertyDefinitionsList />)
    await pressDelete(user, 'to-delete')
    await user.click(await screen.findByRole('button', { name: t('property.delete') }))
    await waitFor(() => {
      expect(vi.mocked(toast.success)).toHaveBeenCalled()
    })

    // It is no step of undo, so what was done before it is none of this view's now.
    expect(useUndoStore.getState().viewStart).toBeGreaterThan(0)
    pressToastUndo(t('propertiesView.deleted'))

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('propertiesView.undoFailed'))
    })
  })
})
