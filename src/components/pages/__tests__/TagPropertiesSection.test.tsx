/**
 * "Fields and bulk edit" on a tag's page, against the mock backend: closed
 * until opened, and left as it was; the tag's keys as chips, added from the space's definitions and
 * removed, each a write of the list; "Set on tagged blocks" previews the
 * counts, writes on confirm, and its refusal shows the backend's reason.
 */

import { invoke, type InvokeArgs } from '@tauri-apps/api/core'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { refuseInvoke } from '@/__tests__/helpers/invoke'
import { TagPropertiesSection } from '@/components/pages/TagPropertiesSection'
import type { PropertyRow } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { PREFERENCES, readPreference, writePreference } from '@/lib/preferences'
import { invalidatePropertyCaches } from '@/lib/property-caches'
import { queryClient } from '@/lib/query-client'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { blocks, properties, SEED_IDS, seedBlocks, spacePropertyDefs } from '@/lib/tauri-mock/seed'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)
const WORK = SEED_IDS.TAG_WORK
const PROJ_1 = SEED_IDS.BLOCK_PROJ_1

function removeLabel(key: string): string {
  return t('tagProperties.removeKey', { key })
}

function tagKeys(): unknown {
  return properties.get(WORK)?.get('tag_properties')?.['value_list'] ?? null
}

beforeEach(async () => {
  vi.clearAllMocks()
  queryClient.clear()
  seedBlocks()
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
    render(<TagPropertiesSection tagId={WORK} />)
    expect(await screen.findByRole('button', { name: removeLabel('context') })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: t('property.addProperty') }))
    await user.click(await screen.findByText('Project'))
    await waitFor(() => expect(tagKeys()).toEqual(['context', 'project']))

    await user.click(await screen.findByRole('button', { name: removeLabel('context') }))
    await waitFor(() => expect(tagKeys()).toEqual(['project']))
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
    await user.keyboard('{Delete}')
    await waitFor(() => expect(tagKeys()).toBeNull())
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
      t('tagProperties.keyAdded', { key: 'shelf' }),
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
    const value = await screen.findByLabelText(t('pageProperty.valueLabel', { key: 'context' }))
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
      t('tagProperties.setDone', { n: 3, key: 'context' }),
      expect.objectContaining({ action: expect.anything() }),
    )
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
    const value = await screen.findByLabelText(t('pageProperty.valueLabel', { key: 'context' }))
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
