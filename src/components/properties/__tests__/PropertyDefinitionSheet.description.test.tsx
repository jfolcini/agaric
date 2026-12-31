/**
 * What a property is for, in Settings › Properties, against the mock backend:
 * every built-in's row says it, a user property's row shows the description
 * its sheet saves, a Save that also renames moves the description with the
 * key, the toast's Undo takes it off again, and a failed write says so.
 */

import { invoke, type InvokeArgs } from '@tauri-apps/api/core'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { PropertyDefinitionsList } from '@/components/properties/PropertyDefinitionsList'
import type { AppError } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { formatPropertyName } from '@/lib/property-utils'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { SEED_IDS, seedBlocks, spacePropertyDefs } from '@/lib/tauri-mock/seed'
import { useSpaceStore } from '@/stores/space'

const mockedInvoke = vi.mocked(invoke)
const PERSONAL = { id: SEED_IDS.SPACE_PERSONAL, name: 'Personal', accent_color: null }

beforeEach(() => {
  vi.clearAllMocks()
  seedBlocks()
  useSpaceStore.setState({ currentSpaceId: PERSONAL.id, availableSpaces: [PERSONAL] })
  mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) => dispatch(cmd, args))
})

async function openSheet(key: string): Promise<HTMLElement> {
  const user = userEvent.setup()
  await user.click(
    await screen.findByRole('button', {
      name: t('propertiesView.editLabel', { key: formatPropertyName(key, t) }),
    }),
  )
  return screen.findByRole('dialog')
}

function descriptionBox(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole('textbox', { name: t('propertiesView.descriptionLabel') })
}

function heldDescription(key: string): unknown {
  return spacePropertyDefs(PERSONAL.id).get(key)?.['description']
}

describe('property descriptions', () => {
  it("shows what each built-in is for on its row, and a user property's own description", async () => {
    await dispatch('set_property_def_description', {
      spaceId: PERSONAL.id,
      key: 'context',
      description: 'Where the task happens',
    })
    render(<PropertyDefinitionsList />)
    await userEvent.setup().click(await screen.findByTestId('properties-builtin-toggle'))

    expect(
      await screen.findByText(t('propertiesView.builtinDescription.dueDate')),
    ).toBeInTheDocument()
    expect(screen.getByText(t('propertiesView.builtinDescription.todoState'))).toBeInTheDocument()
    const row = screen.getByRole('button', {
      name: t('propertiesView.editLabel', { key: 'Context' }),
    })
    expect(row).toHaveAccessibleDescription('Where the task happens')
  })

  it('saves a description the list shows and the space keeps; Undo takes it off', async () => {
    const user = userEvent.setup()
    render(<PropertyDefinitionsList />)
    const dialog = await openSheet('context')
    expect(descriptionBox(dialog)).toHaveValue('')
    await user.type(descriptionBox(dialog), '  Where the task happens ')
    await user.click(within(dialog).getByRole('button', { name: t('action.save') }))

    expect(await screen.findByText('Where the task happens')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(heldDescription('context')).toBe('Where the task happens')

    const call = vi
      .mocked(toast.success)
      .mock.calls.find(([shown]) => shown === t('propertiesView.descriptionSaved'))
    const action = (call?.[1] as { action?: { label: string; onClick: () => void } } | undefined)
      ?.action
    expect(action?.label).toBe(t('action.undo'))
    action?.onClick()

    await waitFor(() =>
      expect(screen.queryByText('Where the task happens')).not.toBeInTheDocument(),
    )
    expect(heldDescription('context')).toBeUndefined()
  })

  it('moves the description with the key when one Save also renames it', async () => {
    const user = userEvent.setup()
    render(<PropertyDefinitionsList />)
    const dialog = await openSheet('context')
    const name = within(dialog).getByRole('textbox', { name: t('propertiesView.nameLabel') })
    await user.clear(name)
    await user.type(name, 'setting')
    await user.type(descriptionBox(dialog), 'Where the task happens')
    await user.click(within(dialog).getByRole('button', { name: t('action.save') }))

    expect(await screen.findByText('Setting')).toBeInTheDocument()
    expect(heldDescription('setting')).toBe('Where the task happens')
    expect(spacePropertyDefs(PERSONAL.id).has('context')).toBe(false)
  })

  it('clearing the box takes the description off', async () => {
    const user = userEvent.setup()
    await dispatch('set_property_def_description', {
      spaceId: PERSONAL.id,
      key: 'context',
      description: 'Where the task happens',
    })
    render(<PropertyDefinitionsList />)
    const dialog = await openSheet('context')
    expect(descriptionBox(dialog)).toHaveValue('Where the task happens')
    await user.clear(descriptionBox(dialog))
    await user.click(within(dialog).getByRole('button', { name: t('action.save') }))

    await waitFor(() =>
      expect(screen.queryByText('Where the task happens')).not.toBeInTheDocument(),
    )
    expect(heldDescription('context')).toBeUndefined()
  })

  it('says the description failed when the IPC fails, and keeps the sheet open', async () => {
    const user = userEvent.setup()
    const failure: AppError = { kind: 'database', message: 'disk I/O error' }
    mockedInvoke.mockImplementation(async (cmd: string, args?: InvokeArgs) =>
      cmd === 'set_property_def_description' ? Promise.reject(failure) : dispatch(cmd, args),
    )
    render(<PropertyDefinitionsList />)
    const dialog = await openSheet('context')
    await user.type(descriptionBox(dialog), 'Where the task happens')
    await user.click(within(dialog).getByRole('button', { name: t('action.save') }))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(t('propertiesView.descriptionFailed'))
    })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(heldDescription('context')).toBeUndefined()
  })

  it('has no a11y violations with the descriptions shown', async () => {
    const { container } = render(<PropertyDefinitionsList />)
    await userEvent.setup().click(await screen.findByTestId('properties-builtin-toggle'))
    expect(
      await screen.findByText(t('propertiesView.builtinDescription.dueDate')),
    ).toBeInTheDocument()
    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})
