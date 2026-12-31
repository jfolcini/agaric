/**
 * "Fields and bulk edit" on a tag's page, against the mock backend: closed
 * until opened, and left as it was; the tag's keys as chips, added from the space's definitions and
 * removed, each a write of the list; "Set on tagged blocks" previews the
 * counts, writes on confirm, and its refusal shows the backend's reason.
 */

import { invoke, type InvokeArgs } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { refuseInvoke } from '@/__tests__/helpers/invoke'
import { heldDuring } from '@/__tests__/helpers/undo-holds'
import { TagPropertiesSection } from '@/components/pages/TagPropertiesSection'
import { performPageRedo, performPageUndo } from '@/hooks/useUndoShortcuts'
import type { PropertyRow } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { PREFERENCES, readPreference, writePreference } from '@/lib/preferences'
import { invalidatePropertyCaches } from '@/lib/property-caches'
import { formatPropertyName } from '@/lib/property-utils'
import { queryClient } from '@/lib/query-client'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { blocks, properties, SEED_IDS, seedBlocks, spacePropertyDefs } from '@/lib/tauri-mock/seed'
import { useSpaceStore } from '@/stores/space'
import { newestInView, useUndoStore } from '@/stores/undo'

const mockedInvoke = vi.mocked(invoke)
const WORK = SEED_IDS.TAG_WORK
const PROJ_1 = SEED_IDS.BLOCK_PROJ_1

function removeLabel(key: string): string {
  return t('tagProperties.removeKey', { key: formatPropertyName(key, t) })
}

function tagKeys(): unknown {
  return properties.get(WORK)?.get('tag_properties')?.['value_list'] ?? null
}

beforeEach(async () => {
  vi.clearAllMocks()
  queryClient.clear()
  seedBlocks()
  useUndoStore.setState({ pages: new Map(), undone: new Set(), viewStart: 0 })
  writePreference(PREFERENCES.tagFieldsCollapsed, false)
  const spaceId = blocks.get(WORK)?.['space_id'] as string
  useSpaceStore.setState({
    currentSpaceId: spaceId,
    availableSpaces: [{ id: spaceId, name: 'Space', accent_color: null }],
  })
  mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
  await dispatch('set_property', {
    blockId: WORK,
    key: 'tag_properties',
    value: { value_list: ['context'] },
  })
})

describe('TagPropertiesSection', () => {
  it('is closed until it is opened, and stays as it was left', async () => {
    localStorage.clear()
    const user = userEvent.setup()
    const { container, unmount } = render(<TagPropertiesSection tagId={WORK} />)
    const section = t('tagProperties.section')
    const header = () => screen.getByRole('button', { name: new RegExp(`${section}$`) })
    expect(header()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText(t('tagProperties.title'))).not.toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()

    await user.click(header())
    expect(await screen.findByRole('button', { name: removeLabel('context') })).toBeInTheDocument()
    unmount()

    render(<TagPropertiesSection tagId={WORK} />)
    expect(header()).toHaveAttribute('aria-expanded', 'true')
    await user.click(header())
    expect(header()).toHaveAttribute('aria-expanded', 'false')
    expect(readPreference(PREFERENCES.tagFieldsCollapsed)).toBe(true)
  })

  it('adds a key from the definitions and removes one, writing the list', async () => {
    const user = userEvent.setup()
    const held = heldDuring(mockedInvoke, 'set_property')
    render(<TagPropertiesSection tagId={WORK} />)
    expect(await screen.findByRole('button', { name: removeLabel('context') })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: t('property.addProperty') }))
    await user.click(await screen.findByText('Project'))
    await waitFor(() => expect(tagKeys()).toEqual(['context', 'project']))
    expect(held).toEqual([true])

    await user.click(await screen.findByRole('button', { name: removeLabel('context') }))
    await waitFor(() => expect(tagKeys()).toEqual(['project']))
    // One toast per tag: an older one's Undo would take back the later keys too.
    expect(vi.mocked(toast.success)).toHaveBeenLastCalledWith(
      t('tagProperties.keyRemoved', { key: 'Context' }),
      expect.objectContaining({ id: `tag_properties:${WORK}` }),
    )
  })

  it('shows a key again that was hidden in the table when it left the tag', async () => {
    const user = userEvent.setup()
    const table = (hidden: string[]) => JSON.stringify({ sort: [], order: ['context'], hidden })
    const stored = async () =>
      ((await dispatch('get_properties', { blockId: WORK })) as PropertyRow[]).find(
        ({ key }) => key === 'tag_table',
      )?.value_text
    await dispatch('set_property', {
      blockId: WORK,
      key: 'tag_table',
      value: { value_text: table(['project', 'effort']) },
    })
    render(<TagPropertiesSection tagId={WORK} />)
    await user.click(await screen.findByRole('button', { name: t('property.addProperty') }))
    await user.click(await screen.findByText('Project'))
    await waitFor(async () =>
      expect(JSON.parse((await stored()) ?? '')).toMatchObject({ hidden: ['effort'] }),
    )
    await waitFor(() => expect(tagKeys()).toEqual(['context', 'project']))
  })

  it('says so when the keys cannot be read, and when a change is not saved', async () => {
    const user = userEvent.setup()
    const restore = refuseInvoke(mockedInvoke, ['get_properties'])
    const { unmount } = render(<TagPropertiesSection tagId={WORK} />)
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('tagProperties.loadFailed')))
    // Adding to a list that is not known would write over it.
    expect(screen.queryByRole('button', { name: t('property.addProperty') })).toBeNull()
    restore()
    unmount()

    queryClient.clear()
    render(<TagPropertiesSection tagId={WORK} />)
    const remove = await screen.findByRole('button', { name: removeLabel('context') })
    vi.mocked(toast.error).mockClear()
    refuseInvoke(mockedInvoke, ['set_property', 'delete_property'])
    await user.click(remove)
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(vi.mocked(toast.error).mock.lastCall?.[0]).toContain(t('tagProperties.saveFailed'))
    expect(tagKeys()).toEqual(['context'])
    expect(remove).toBeInTheDocument()
  })

  it('Delete on a key’s × removes it, as on every chip', async () => {
    const user = userEvent.setup()
    render(<TagPropertiesSection tagId={WORK} />)
    ;(await screen.findByRole('button', { name: removeLabel('context') })).focus()
    expect(screen.getByRole('list', { name: t('tagProperties.title') })).toBeInTheDocument()
    await user.keyboard('{Delete}')
    await waitFor(() => expect(tagKeys()).toBeNull())
    await waitFor(() => expect(screen.queryByRole('list')).not.toBeInTheDocument())
  })

  async function createProperty(user: ReturnType<typeof userEvent.setup>, key: string) {
    await user.click(await screen.findByRole('button', { name: t('property.addProperty') }))
    await user.type(await screen.findByLabelText(t('pageProperty.searchLabel')), key)
    await user.click(
      await screen.findByRole('button', {
        name: new RegExp(`^${t('pageProperty.createButton', { name: key })}`),
      }),
    )
    await user.click(screen.getByRole('button', { name: t('pageProperty.createDefinitionButton') }))
  }

  it('creates a property with a new name and adds its key to the list', async () => {
    const user = userEvent.setup()
    render(<TagPropertiesSection tagId={WORK} />)
    await screen.findByRole('button', { name: removeLabel('context') })
    await createProperty(user, 'shelf')

    expect(await screen.findByRole('button', { name: removeLabel('shelf') })).toBeInTheDocument()
    expect(tagKeys()).toEqual(['context', 'shelf'])
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
      t('tagProperties.keyAdded', { key: 'Shelf' }),
      expect.anything(),
    )
    const spaceId = useSpaceStore.getState().currentSpaceId as string
    expect(spacePropertyDefs(spaceId).get('shelf')).toMatchObject({ value_type: 'text' })
  })

  it('keeps a key it already lists once when its name is created again', async () => {
    const user = userEvent.setup()
    render(<TagPropertiesSection tagId={WORK} />)
    await screen.findByRole('button', { name: removeLabel('context') })
    await createProperty(user, 'context')

    // The picker closes once the add is done.
    await waitFor(() =>
      expect(screen.queryByLabelText(t('pageProperty.searchLabel'))).not.toBeInTheDocument(),
    )
    expect(tagKeys()).toEqual(['context'])
  })

  it('Enter on the name of a key it already lists adds no other one', async () => {
    const user = userEvent.setup()
    await dispatch('create_property_def', {
      spaceId: useSpaceStore.getState().currentSpaceId,
      key: 'subcontext',
      valueType: 'text',
      options: null,
      multiple: null,
      blockId: null,
    })
    render(<TagPropertiesSection tagId={WORK} />)
    await user.click(await screen.findByRole('button', { name: t('property.addProperty') }))
    const search = await screen.findByLabelText(t('pageProperty.searchLabel'))
    expect(await screen.findByText('Subcontext')).toBeInTheDocument()
    await user.type(search, 'context{Enter}')
    expect(tagKeys()).toEqual(['context'])

    await user.clear(search)
    await user.type(search, 'subcontext{Enter}')
    await waitFor(() => expect(tagKeys()).toEqual(['context', 'subcontext']))
  })

  it('offers a definition written elsewhere while the section is open', async () => {
    const user = userEvent.setup()
    render(<TagPropertiesSection tagId={WORK} />)
    await user.click(await screen.findByRole('button', { name: t('property.addProperty') }))
    expect(await screen.findByText('Project')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByText('Project')).not.toBeInTheDocument())

    // A definition from sync or MCP reaches the app through the change feed's
    // `property_defs` domain, which calls `invalidatePropertyCaches`.
    await dispatch('create_property_def', {
      spaceId: useSpaceStore.getState().currentSpaceId,
      key: 'budget_code',
      valueType: 'text',
      options: null,
      multiple: null,
      description: null,
    })
    invalidatePropertyCaches()

    await user.click(screen.getByRole('button', { name: t('property.addProperty') }))
    expect(await screen.findByText('Budget Code')).toBeInTheDocument()
  })

  it('reports a failed read of the definitions', async () => {
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'list_property_defs') return Promise.reject(new Error('defs down'))
      return dispatch(cmd, args)
    })
    render(<TagPropertiesSection tagId={WORK} />)
    await waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('tagProperties.loadFailed')),
    )
  })

  it('sets a value on the tagged blocks after confirming the counts', async () => {
    const user = userEvent.setup()
    render(<TagPropertiesSection tagId={WORK} />)
    const value = await screen.findByLabelText(t('pageProperty.valueLabel', { key: 'Context' }))
    await user.type(value, '@home')
    await user.tab()
    await user.click(screen.getByRole('button', { name: t('tagProperties.setButton') }))

    // PROJ_1, PROJ_2 and an inline `#work` lack `context`; the meeting block holds one.
    const dialog = await screen.findByRole('alertdialog')
    expect(
      within(dialog).getByText(t('tagProperties.confirmDescription', { added: 3 })),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: t('tagProperties.confirmButton') }))
    await waitFor(() =>
      expect(properties.get(PROJ_1)?.get('context')?.['value_text']).toBe('@home'),
    )
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
      t('tagProperties.setDone', { n: 3, key: 'Context' }),
      expect.objectContaining({ action: expect.anything() }),
    )
    expect(newestInView('undo')).toBe(WORK)
    await act(() => performPageUndo(WORK))
    expect(properties.get(PROJ_1)?.get('context')).toBeUndefined()
  })

  describe('defaults', () => {
    const defaults = (): unknown => {
      const text = properties.get(WORK)?.get('tag_defaults')?.['value_text']
      return typeof text === 'string' ? JSON.parse(text) : null
    }
    const editor = (key: string) =>
      screen.findByRole('group', {
        name: t('tagProperties.defaultLabel', { key: formatPropertyName(key, t) }),
      })

    /** The tag lists `defs`' keys, each with its definition. */
    async function list(
      defs: ReadonlyArray<{ key: string; type: string; options?: string[]; multiple?: boolean }>,
    ): Promise<void> {
      for (const { key, type, options, multiple } of defs) {
        await dispatch('create_property_def', {
          spaceId: useSpaceStore.getState().currentSpaceId,
          key,
          valueType: type,
          options: options ? JSON.stringify(options) : null,
          multiple: multiple ?? null,
        })
      }
      await dispatch('set_property', {
        blockId: WORK,
        key: 'tag_properties',
        value: { value_list: defs.map(({ key }) => key) },
      })
      invalidatePropertyCaches()
    }

    it('writes a default beside its key, takes it back by Undo and away by its ×', async () => {
      const user = userEvent.setup()
      const held = heldDuring(mockedInvoke, 'set_property')
      render(<TagPropertiesSection tagId={WORK} />)
      const context = within(await editor('context'))
      expect(context.getByText(t('tagProperties.default'))).toBeInTheDocument()
      expect(context.queryByRole('button')).not.toBeInTheDocument()
      const field = context.getByRole('textbox')
      await user.type(field, '@home')
      await user.tab()
      await waitFor(() => expect(defaults()).toEqual({ context: '@home' }))
      expect(held).toEqual([true])
      await dispatch('add_tag', { blockId: SEED_IDS.BLOCK_GS_1, tagId: WORK })
      expect(properties.get(SEED_IDS.BLOCK_GS_1)?.get('context')?.['value_text']).toBe('@home')

      const [message, options] = vi.mocked(toast.success).mock.lastCall ?? []
      expect(message).toBe(t('tagProperties.defaultSaved', { key: 'Context' }))
      // One toast per tag: an older one's Undo would take back the later defaults too.
      expect(options).toMatchObject({ id: `tag_defaults:${WORK}` })
      const action = (options as { action: { onClick: (e: unknown) => void } }).action
      await act(async () => action.onClick({ preventDefault: () => {} }))
      await waitFor(() => expect(defaults()).toBeNull())
      await waitFor(() => expect(field).toHaveValue(''))
      // Ctrl+Y and Ctrl+Z take the same step, and the field follows.
      await act(() => performPageRedo(WORK))
      await waitFor(() => expect(field).toHaveValue('@home'))
      await act(() => performPageUndo(WORK))
      await waitFor(() => expect(field).toHaveValue(''))

      await user.type(field, '@work')
      await user.tab()
      await user.click(
        await screen.findByRole('button', {
          name: t('tagProperties.removeDefault', { key: 'Context' }),
        }),
      )
      await waitFor(() => expect(defaults()).toBeNull())
      expect(vi.mocked(toast.success)).toHaveBeenLastCalledWith(
        t('tagProperties.defaultRemoved', { key: 'Context' }),
        expect.objectContaining({ action: expect.anything() }),
      )
    })

    it('an emptied field takes the default away, an untouched one writes nothing', async () => {
      const user = userEvent.setup()
      render(<TagPropertiesSection tagId={WORK} />)
      const field = within(await editor('context')).getByRole('textbox')
      await user.type(field, '   ')
      await user.tab()
      expect(vi.mocked(toast.success)).not.toHaveBeenCalled()
      await user.clear(field)
      await user.type(field, 'a')
      await user.tab()
      await waitFor(() => expect(defaults()).toEqual({ context: 'a' }))
      await user.clear(field)
      await user.tab()
      await waitFor(() => expect(defaults()).toBeNull())
    })

    it('takes each type in its own editor, and a date as the day a block is tagged', async () => {
      await list([
        { key: 'copies', type: 'number' },
        { key: 'begun', type: 'date' },
        { key: 'owned', type: 'boolean' },
        { key: 'phase', type: 'select', options: ['draft', 'final'] },
      ])
      const user = userEvent.setup()
      const { container } = render(<TagPropertiesSection tagId={WORK} />)
      const today = t('tagProperties.defaultToday')
      await user.type(within(await editor('copies')).getByRole('textbox'), '3')
      await user.tab()
      await user.click(within(await editor('begun')).getByRole('button', { name: today }))
      await user.click(within(await editor('owned')).getByRole('checkbox'))
      await user.selectOptions(within(await editor('phase')).getByRole('combobox'), 'final')
      await waitFor(() =>
        expect(defaults()).toEqual({ copies: '3', begun: 'today', owned: 'true', phase: 'final' }),
      )
      // The date's button reads it, and there is nothing left to pick it with.
      const begun = within(await editor('begun'))
      expect(
        begun.getByRole('button', { name: t('tagProperties.defaultLabel', { key: 'Begun' }) }),
      ).toHaveTextContent(today)
      expect(begun.queryByRole('button', { name: today })).not.toBeInTheDocument()
      expect(await axe(container)).toHaveNoViolations()
    })

    // The press on the second field's button leaves the first, which writes then.
    it('keeps both of two defaults written at once', async () => {
      await list([
        { key: 'copies', type: 'number' },
        { key: 'begun', type: 'date' },
      ])
      const user = userEvent.setup()
      render(<TagPropertiesSection tagId={WORK} />)
      const today = within(await editor('begun')).getByRole('button', {
        name: t('tagProperties.defaultToday'),
      })
      const copies = within(await editor('copies')).getByRole('textbox')
      await user.type(copies, '3')
      fireEvent.blur(copies)
      fireEvent.click(today)
      await waitFor(() => expect(defaults()).toEqual({ copies: '3', begun: 'today' }))
    })

    it('offers no default for a key that holds a list, and drops one no longer listed', async () => {
      await list([
        { key: 'genres', type: 'text', multiple: true },
        { key: 'note', type: 'text' },
      ])
      await dispatch('set_property', {
        blockId: WORK,
        key: 'tag_defaults',
        value: { value_text: '{"gone":"x"}' },
      })
      // A property of the tag's own, read before its defaults.
      await dispatch('set_property', {
        blockId: WORK,
        key: 'about',
        value: { value_text: 'not JSON' },
      })
      const user = userEvent.setup()
      render(<TagPropertiesSection tagId={WORK} />)
      expect(await screen.findAllByText(t('tagProperties.noDefault'))).toHaveLength(1)
      await user.type(within(await editor('note')).getByRole('textbox'), 'n')
      await user.tab()
      await waitFor(() => expect(defaults()).toEqual({ note: 'n' }))
      // "Set on tagged blocks" starts on the one key it can set.
      expect(
        screen.getByLabelText(t('pageProperty.valueLabel', { key: 'Note' })),
      ).toBeInTheDocument()
    })

    it('says so when a default is not saved', async () => {
      const user = userEvent.setup()
      render(<TagPropertiesSection tagId={WORK} />)
      const field = within(await editor('context')).getByRole('textbox')
      refuseInvoke(mockedInvoke, ['set_property'])
      await user.type(field, 'a')
      await user.tab()
      await waitFor(() =>
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
          expect.stringContaining(t('tagProperties.saveFailed')),
        ),
      )
      expect(defaults()).toBeNull()
    })
  })

  describe('the pages a key takes', () => {
    const PERSONAL = SEED_IDS.TAG_PERSONAL
    const taking = (tag: string): unknown =>
      properties.get(tag)?.get('tag_referenced_by')?.['value_list'] ?? null
    const picker = (): Promise<HTMLElement> =>
      screen.findByRole('combobox', { name: t('tagProperties.pagesLabel', { key: 'Writer' }) })

    beforeEach(async () => {
      await dispatch('create_property_def', {
        spaceId: useSpaceStore.getState().currentSpaceId,
        key: 'writer',
        valueType: 'ref',
        options: null,
        multiple: null,
      })
      await dispatch('set_property', {
        blockId: WORK,
        key: 'tag_properties',
        value: { value_list: ['writer'] },
      })
    })

    it('are those of the tag picked, any again, and what Undo brings back', async () => {
      const user = userEvent.setup()
      await dispatch('set_property', {
        blockId: PERSONAL,
        key: 'tag_referenced_by',
        value: { value_list: ['host'] },
      })
      const { container } = render(<TagPropertiesSection tagId={WORK} />)
      expect(await picker()).toHaveTextContent(t('tagProperties.anyPage'))
      await user.selectOptions(await picker(), '#personal')
      await waitFor(() => expect(taking(PERSONAL)).toEqual(['host', 'writer']))
      await waitFor(async () => expect(await picker()).toHaveTextContent('#personal'))
      expect(await axe(container)).toHaveNoViolations()

      await user.selectOptions(await picker(), '#work')
      await waitFor(() => expect(taking(PERSONAL)).toEqual(['host']))
      expect(taking(WORK)).toEqual(['writer'])
      const [message, options] = vi.mocked(toast.success).mock.lastCall ?? []
      expect(message).toBe(t('tagProperties.pagesOfTag', { key: 'Writer', tag: 'work' }))
      const undo = options?.action as unknown as { onClick: () => void }
      act(() => undo.onClick())
      await waitFor(() => expect(taking(PERSONAL)).toEqual(['host', 'writer']))
      expect(taking(WORK)).toBeNull()

      await waitFor(async () => expect(await picker()).toHaveTextContent('#personal'))
      await user.selectOptions(await picker(), t('tagProperties.anyPage'))
      await waitFor(() => expect(taking(PERSONAL)).toEqual(['host']))
    })

    it('stay as they were, and say so, when the change is not saved', async () => {
      const user = userEvent.setup()
      render(<TagPropertiesSection tagId={WORK} />)
      const control = await picker()
      refuseInvoke(mockedInvoke, ['set_property'])
      await user.selectOptions(control, '#personal')
      await waitFor(() =>
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
          expect.stringContaining(t('tagProperties.saveFailed')),
        ),
      )
      expect(taking(PERSONAL)).toBeNull()
      expect(control).toHaveTextContent(t('tagProperties.anyPage'))
    })
  })

  it("shows the backend's reason when the preview is refused", async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => {
      if (cmd === 'preview_set_property_on_tagged_blocks') {
        return Promise.reject(Object.assign(new Error('not this one'), { kind: 'validation' }))
      }
      return dispatch(cmd, args)
    })
    render(<TagPropertiesSection tagId={WORK} />)
    const value = await screen.findByLabelText(t('pageProperty.valueLabel', { key: 'Context' }))
    await user.type(value, '@home')
    await user.tab()
    await user.click(screen.getByRole('button', { name: t('tagProperties.setButton') }))
    await waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(expect.stringContaining('not this one')),
    )
    expect(properties.get(PROJ_1)?.get('context')).toBeUndefined()
  })

  it('has no a11y violations', async () => {
    const { container } = render(<TagPropertiesSection tagId={WORK} />)
    await screen.findByRole('button', { name: removeLabel('context') })
    expect(await axe(container)).toHaveNoViolations()
  })
})
