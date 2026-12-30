// @vitest-environment jsdom
// jsdom (not the default happy-dom): happy-dom's querySelectorAll throws on the
// attribute selectors axe-core synthesizes from aria-labels that embed double
// quotes (the view names `"My view"`), so the a11y audit must run under jsdom.
//
// Saved queries are view pages: `invoke` is routed through the real
// tauri-mock `dispatch`, so each assertion re-reads the stored pages.
import type { InvokeArgs } from '@tauri-apps/api/core'
import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { heldDuring } from '@/__tests__/helpers/undo-holds'
import { SavedViews } from '@/components/AdvancedQuery/SavedViews'
import { writeText } from '@/lib/clipboard'
import { i18n, t } from '@/lib/i18n'
import { loadSavedViews, saveView } from '@/lib/saved-views'
import { dispatch } from '@/lib/tauri-mock/handlers'
import { blocks, seedBlocks } from '@/lib/tauri-mock/seed'
import { SEED_IDS } from '@/lib/tauri-mock/seed'
import {
  type SavedQuerySpec,
  selectAdvancedQueryBuilderForSpace,
  selectAdvancedQueryControlsForSpace,
  parseQuerySpec,
  useAdvancedQueryStore,
} from '@/stores/advancedQuery'
import { useSpaceStore } from '@/stores/space'
import { newestInView, useUndoStore } from '@/stores/undo'

const device = vi.hoisted(() => ({ phone: false }))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: () => device.phone }))

vi.mock('@/lib/clipboard', () => ({ writeText: vi.fn(async () => {}) }))

const mockedWriteText = vi.mocked(writeText)
const mockedToastSuccess = vi.mocked(toast.success)
const mockedToastError = vi.mocked(toast.error)

const SPACE_ID = SEED_IDS.SPACE_PERSONAL

/** A spec used by the load path. */
const SAMPLE_SPEC: SavedQuerySpec = {
  filter: { type: 'And', children: [{ type: 'Leaf', primitive: { type: 'Tag', tag: 'work' } }] },
  sort: [],
  fulltext: 'hello',
  group_by: null,
  aggregates: [],
}

const TODO_SPEC: SavedQuerySpec = {
  filter: {
    type: 'And',
    children: [
      {
        type: 'Leaf',
        primitive: { type: 'State', values: ['TODO'], is_null: false, exclude: false },
      },
    ],
  },
  sort: [],
  fulltext: 'budget',
  group_by: null,
  aggregates: [],
}

const WORST_FIRST: SavedQuerySpec['sort'] = [{ source: { type: 'Relevance' }, desc: true }]

const OTHER_SPEC: SavedQuerySpec = { ...SAMPLE_SPEC, fulltext: '' }

function resetStore(): void {
  useAdvancedQueryStore.setState({
    filtersBySpace: {},
    buildersBySpace: {},
    controlsBySpace: {},
    viewBySpace: {},
    nextAddId: 0,
  })
}

/** The menu over a query that no view holds, or over `spec`. */
function renderPicker(spec: SavedQuerySpec = OTHER_SPEC): ReturnType<typeof render> {
  return render(<SavedViews spaceKey={SPACE_ID} spec={spec} />)
}

const trigger = (): HTMLElement => screen.getByTestId('saved-views-trigger')

async function openMenu(user: UserEvent): Promise<HTMLElement> {
  await user.click(trigger())
  return screen.findByTestId('saved-views-menu')
}

/** Open the menu and turn it into `name`'s own. */
async function openActions(user: UserEvent, name: string): Promise<HTMLElement> {
  const menu = await openMenu(user)
  await user.click(
    await within(menu).findByRole('button', {
      name: t('pageBrowser.savedViews.actions', { name }),
    }),
  )
  return menu
}

async function openRename(user: UserEvent, name: string): Promise<HTMLElement> {
  const menu = await openActions(user, name)
  await user.click(within(menu).getByRole('button', { name: t('advancedQuery.savedViews.rename') }))
  return screen.findByRole('dialog', { name: t('advancedQuery.savedViews.rename') })
}

/** The names of the space's live saved views, read back from the store. */
async function storedNames(spaceId = SPACE_ID): Promise<string[]> {
  return (await loadSavedViews(spaceId)).map((v) => v.name)
}

/** The views the open menu lists, once it has read them. */
async function rowNames(menu: HTMLElement): Promise<string[]> {
  const rows = await within(menu).findAllByRole('listitem')
  return rows.map((row) => row.textContent ?? '')
}

beforeEach(async () => {
  vi.clearAllMocks()
  device.phone = false
  localStorage.clear()
  seedBlocks()
  vi.mocked(invoke).mockImplementation(async (cmd: string, args?: InvokeArgs) =>
    dispatch(cmd, args),
  )
  useSpaceStore.setState({ currentSpaceId: SPACE_ID })
  useUndoStore.setState({ pages: new Map(), undone: new Set(), viewStart: 0 })
  resetStore()
  await saveView(SPACE_ID, 'My view', { kind: 'query', spec: SAMPLE_SPEC })
})

afterEach(resetStore)

describe('SavedViews', () => {
  it("lists the space's saved queries, not its Pages views and not another space's", async () => {
    await saveView(SEED_IDS.SPACE_WORK, 'Other space view', { kind: 'query', spec: SAMPLE_SPEC })
    await saveView(SPACE_ID, 'A Pages view', { kind: 'pages', sort: 'recent', filters: [] })
    renderPicker()

    expect(await rowNames(await openMenu(userEvent.setup()))).toEqual(['My view'])
  })

  it('shows the empty state when the space has no views', async () => {
    const view = [...blocks.values()].find((b) => b['content'] === 'My view')
    if (view) view['deleted_at'] = 1
    renderPicker()
    const menu = await openMenu(userEvent.setup())
    expect(await within(menu).findByText(t('pageBrowser.savedViews.empty'))).toBeInTheDocument()
  })

  it('says once that a view cannot be saved with no space to save it in', async () => {
    const user = userEvent.setup()
    renderPicker()
    act(() => void useSpaceStore.setState({ currentSpaceId: null }))
    const menu = await openMenu(user)
    await user.click(within(menu).getByTestId('saved-views-save-current'))
    const dialog = await screen.findByRole('dialog', {
      name: t('pageBrowser.savedViews.dialogTitle'),
    })
    await user.type(within(dialog).getByRole('textbox'), 'Nowhere{Enter}')
    await waitFor(() => expect(mockedToastError).toHaveBeenCalled())
    await act(async () => {})
    expect(mockedToastError.mock.calls.map(([text]) => text)).toEqual([
      t('advancedQuery.savedViews.saveError'),
    ])
    expect(await storedNames()).toEqual(['My view'])
  })

  it('lists a view saved while it is mounted', async () => {
    renderPicker()
    const menu = await openMenu(userEvent.setup())
    await rowNames(menu)
    await act(() => saveView(SPACE_ID, 'Saved later', { kind: 'query', spec: SAMPLE_SPEC }))
    expect(await within(menu).findByText('Saved later')).toBeInTheDocument()
  })

  it('loads a view: parses its spec and hydrates the builder + controls', async () => {
    renderPicker()
    const user = userEvent.setup()
    const menu = await openMenu(user)
    await user.click(
      await within(menu).findByRole('button', {
        name: t('pageBrowser.savedViews.apply', { name: 'My view' }),
      }),
    )

    const builder = selectAdvancedQueryBuilderForSpace(useAdvancedQueryStore.getState(), SPACE_ID)
    expect(builder.children).toHaveLength(1)
    expect(builder.children[0]).toMatchObject({
      kind: 'leaf',
      primitive: { type: 'Tag', tag: 'work' },
    })
    const controls = selectAdvancedQueryControlsForSpace(useAdvancedQueryStore.getState(), SPACE_ID)
    expect(controls.fulltext).toBe('hello')
    expect(mockedToastSuccess).not.toHaveBeenCalled()
  })

  it('names the view on screen on its button, past one that cannot be read, and no other', async () => {
    await saveView(SPACE_ID, 'Aardvark', { kind: 'query', spec: { sort: [] } })
    const { rerender } = renderPicker(SAMPLE_SPEC)
    await waitFor(() => expect(trigger()).toHaveTextContent('My view'))

    rerender(<SavedViews spaceKey={SPACE_ID} spec={OTHER_SPEC} />)
    expect(trigger()).toHaveTextContent(t('pageBrowser.savedViews.trigger'))
  })

  it('starts a new query, with nothing of the one on screen', async () => {
    const user = userEvent.setup()
    const onNew = vi.fn()
    const store = useAdvancedQueryStore.getState()
    store.loadView(SPACE_ID, parseQuerySpec(TODO_SPEC))
    store.setFulltext(SPACE_ID, 'budget')
    store.setLoadedView(SPACE_ID, 'VIEW')
    render(<SavedViews spaceKey={SPACE_ID} spec={TODO_SPEC} onNew={onNew} />)
    const menu = await openMenu(user)

    await user.click(within(menu).getByRole('button', { name: t('advancedQuery.savedViews.new') }))

    const { buildersBySpace, controlsBySpace, viewBySpace } = useAdvancedQueryStore.getState()
    expect(buildersBySpace[SPACE_ID]).toBeUndefined()
    expect(controlsBySpace[SPACE_ID]).toBeUndefined()
    expect(viewBySpace[SPACE_ID]).toBeUndefined()
    expect(onNew).toHaveBeenCalledOnce()
  })

  it('saves the changes to an opened view in it, and offers that for no other query', async () => {
    const user = userEvent.setup()
    const { rerender } = renderPicker()
    const saveChanges = t('pageBrowser.savedViews.saveChanges', { name: 'My view' })
    const held = heldDuring(vi.mocked(invoke), 'set_property')
    let menu = await openMenu(user)
    const open = t('pageBrowser.savedViews.apply', { name: 'My view' })
    const row = await within(menu).findByRole('button', { name: open })
    expect(within(menu).queryByRole('button', { name: saveChanges })).not.toBeInTheDocument()
    await user.click(row)

    rerender(<SavedViews spaceKey={SPACE_ID} spec={SAMPLE_SPEC} />)
    menu = await openMenu(user)
    expect(within(menu).queryByRole('button', { name: saveChanges })).not.toBeInTheDocument()
    await user.keyboard('{Escape}')

    rerender(<SavedViews spaceKey={SPACE_ID} spec={TODO_SPEC} />)
    menu = await openMenu(user)
    expect(within(menu).getAllByRole('button')[1]).toHaveAccessibleName(saveChanges)
    expect(await axe(menu)).toHaveNoViolations()
    await user.click(within(menu).getByRole('button', { name: saveChanges }))
    await waitFor(() => expect(trigger()).toHaveTextContent('My view'))
    const stored = await loadSavedViews(SPACE_ID)
    expect(stored.map(({ name, payload }) => [name, payload])).toEqual([
      ['My view', { kind: 'query', spec: TODO_SPEC }],
    ])
    expect(held).toEqual([true])
    expect(newestInView('undo')).toBe(stored[0]?.id)
    // The query it had is nowhere else, so the toast gives it back.
    const [message, options] = mockedToastSuccess.mock.calls[0] ?? []
    expect(message).toBe(t('pageBrowser.savedViews.changesSaved', { name: 'My view' }))
    const { action } = options as unknown as { action: { onClick: () => void } }
    act(() => action.onClick())
    await waitFor(async () => {
      const [view] = await loadSavedViews(SPACE_ID)
      expect(view?.payload).toEqual({ kind: 'query', spec: SAMPLE_SPEC })
    })
  })

  it('keeps a refused name in the dialog with the reason, and offers changes to the view it saves', async () => {
    const user = userEvent.setup()
    const { rerender } = renderPicker()
    await user.click(within(await openMenu(user)).getByTestId('saved-views-save-current'))
    const dialog = await screen.findByTestId('save-view-dialog')
    const field = within(dialog).getByRole('textbox')
    await user.type(field, 'My view{Enter}')
    const reason = t('advancedQuery.savedViews.nameTaken', { name: 'My view' })
    await waitFor(() => expect(field).toHaveAccessibleDescription(reason))
    expect(field).toHaveValue('My view')
    expect(mockedToastError).not.toHaveBeenCalled()

    useUndoStore
      .getState()
      .onNewAction('OLDER', [{ device_id: 'D', seq: 1 }], undefined, { offPage: true })
    await user.type(field, ' 2')
    expect(field).not.toHaveAccessibleDescription(reason)
    await user.keyboard('{Enter}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(await storedNames()).toEqual(['My view', 'My view 2'])
    // Nothing undoes the new view, so nothing older goes in its place.
    expect(newestInView('undo')).toBeNull()

    rerender(<SavedViews spaceKey={SPACE_ID} spec={TODO_SPEC} />)
    expect(
      await within(await openMenu(user)).findByRole('button', {
        name: t('pageBrowser.savedViews.saveChanges', { name: 'My view 2' }),
      }),
    ).toBeInTheDocument()
  })

  it('surfaces a toast error and leaves the builder alone when the spec is invalid', async () => {
    await saveView(SPACE_ID, 'No filter', { kind: 'query', spec: { sort: [] } })
    const onLoad = vi.fn()
    render(<SavedViews spaceKey={SPACE_ID} spec={OTHER_SPEC} onLoad={onLoad} />)
    const user = userEvent.setup()
    const menu = await openMenu(user)
    await user.click(
      await within(menu).findByRole('button', {
        name: t('pageBrowser.savedViews.apply', { name: 'No filter' }),
      }),
    )

    expect(mockedToastError).toHaveBeenCalledTimes(1)
    expect(onLoad).not.toHaveBeenCalled()
    const builder = selectAdvancedQueryBuilderForSpace(useAdvancedQueryStore.getState(), SPACE_ID)
    expect(builder.children).toHaveLength(0)
  })

  it('renames a view and keeps the new name, with no toast to repeat it', async () => {
    const held = heldDuring(vi.mocked(invoke), 'edit_block')
    renderPicker()
    const user = userEvent.setup()
    // Rename dialog (portal) — clear + type the new name, confirm via Save.
    const dialog = await openRename(user, 'My view')
    const input = within(dialog).getByRole('textbox')
    expect(input).toHaveValue('My view')
    await user.clear(input)
    await user.type(input, 'Renamed view')
    await user.click(within(dialog).getByRole('button', { name: t('rename.save') }))

    await waitFor(async () => expect(await storedNames()).toEqual(['Renamed view']))
    expect(await rowNames(await openMenu(user))).toEqual(['Renamed view'])
    expect(blocks.get(newestInView('undo') ?? '')?.['content']).toBe('Renamed view')
    expect(held).toEqual([true])
    expect(mockedToastSuccess).not.toHaveBeenCalled()
    expect(mockedToastError).not.toHaveBeenCalled()
  })

  it('closes the sheet for the rename dialog on a phone', async () => {
    device.phone = true
    renderPicker()
    const dialog = await openRename(userEvent.setup(), 'My view')
    expect(within(dialog).getByRole('textbox')).toHaveValue('My view')
    await waitFor(() => expect(screen.queryByTestId('saved-views-menu')).not.toBeInTheDocument())
  })

  it.each([
    ['a title the space holds', 'Projects', 'advancedQuery.savedViews.nameTaken'],
    ['a date', '2031-04-05', 'advancedQuery.savedViews.nameIsDate'],
  ] as const)('refuses a rename onto %s, saying why, and keeps the name', async (_, name, key) => {
    renderPicker()
    const user = userEvent.setup()
    const dialog = await openRename(user, 'My view')
    const input = within(dialog).getByRole('textbox')
    await user.clear(input)
    await user.type(input, name)
    await user.click(within(dialog).getByRole('button', { name: t('rename.save') }))

    await waitFor(() => expect(mockedToastError).toHaveBeenCalledWith(t(key, { name })))
    expect(await storedNames()).toEqual(['My view'])
  })

  it("goes back from a view's own menu to the ⋯ that opened it, and opens on the list again", async () => {
    renderPicker()
    const user = userEvent.setup()
    const menu = await openActions(user, 'My view')
    const back = within(menu).getByRole('button', { name: t('pageBrowser.savedViews.back') })
    expect(back).toHaveFocus()
    expect(within(menu).getByRole('heading')).toHaveTextContent('My view')

    await user.click(back)
    const more = within(menu).getByRole('button', {
      name: t('pageBrowser.savedViews.actions', { name: 'My view' }),
    })
    expect(more).toHaveFocus()

    await user.click(more)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(menu).not.toBeInTheDocument())
    expect(await rowNames(await openMenu(user))).toEqual(['My view'])
  })

  it('deletes a view to the Trash, and Undo in the toast brings it back', async () => {
    const held = heldDuring(vi.mocked(invoke), 'delete_block')
    renderPicker()
    const user = userEvent.setup()
    const menu = await openActions(user, 'My view')
    await user.click(within(menu).getByRole('button', { name: t('action.delete') }))

    await waitFor(() =>
      expect(mockedToastSuccess).toHaveBeenCalledWith(
        t('pageBrowser.savedViews.deleted', { name: 'My view' }),
        expect.anything(),
      ),
    )
    expect(menu).not.toBeInTheDocument()
    expect(await storedNames()).toEqual([])
    const page = [...blocks.values()].find((b) => b['content'] === 'My view')
    expect(page?.['deleted_at']).not.toBeNull()

    const options = mockedToastSuccess.mock.calls[0]?.[1] as unknown as {
      action: { onClick: () => void }
    }
    expect(newestInView('undo')).toBe(page?.['id'])
    expect(held).toEqual([true])
    act(() => options.action.onClick())
    await waitFor(async () => expect(await storedNames()).toEqual(['My view']))
  })

  it('says a view is deleted in the language the app has by then', async () => {
    const before = i18n.language
    i18n.addResourceBundle('qa', 'translation', {
      'action.delete': 'QA-DELETE',
      'pageBrowser.savedViews.deleted': 'QA-DELETED {{name}}',
    })
    onTestFinished(async () => {
      await act(() => i18n.changeLanguage(before))
      i18n.removeResourceBundle('qa', 'translation')
    })
    renderPicker()
    const user = userEvent.setup()
    const menu = await openActions(user, 'My view')
    await act(() => i18n.changeLanguage('qa'))
    await user.click(within(menu).getByRole('button', { name: 'QA-DELETE' }))

    await waitFor(() =>
      expect(mockedToastSuccess).toHaveBeenCalledWith('QA-DELETED My view', expect.anything()),
    )
  })

  it('says so when the backend refuses the Undo of a delete', async () => {
    renderPicker()
    const user = userEvent.setup()
    const menu = await openActions(user, 'My view')
    await user.click(within(menu).getByRole('button', { name: t('action.delete') }))
    await waitFor(() => expect(mockedToastSuccess).toHaveBeenCalled())
    vi.mocked(invoke).mockImplementation((cmd: string, args?: InvokeArgs) =>
      cmd === 'undo_op'
        ? Promise.reject({ kind: 'database', message: 'disk I/O error' })
        : Promise.resolve(dispatch(cmd, args)),
    )

    const options = mockedToastSuccess.mock.calls[0]?.[1] as unknown as {
      action: { onClick: () => void }
    }
    act(() => options.action.onClick())
    await waitFor(() =>
      expect(vi.mocked(toast.warning)).toHaveBeenCalledWith(t('undo.batchUnavailable')),
    )
    expect(await storedNames()).toEqual([])
  })

  it('reports a delete the backend refuses, and keeps listing the view', async () => {
    vi.mocked(invoke).mockImplementation((cmd: string, args?: InvokeArgs) =>
      cmd === 'delete_block'
        ? Promise.reject({ kind: 'database', message: 'disk I/O error' })
        : Promise.resolve(dispatch(cmd, args)),
    )
    renderPicker()
    const user = userEvent.setup()
    const menu = await openActions(user, 'My view')
    await user.click(within(menu).getByRole('button', { name: t('action.delete') }))

    await waitFor(() =>
      expect(mockedToastError).toHaveBeenCalledWith(t('pageBrowser.savedViews.deleteFailed')),
    )
    expect(await storedNames()).toEqual(['My view'])
  })

  const copyRow = (menu: HTMLElement): HTMLElement =>
    within(menu).getByRole('button', { name: t('advancedQuery.savedViews.copyAsBlock') })

  it('copies a view as a query block, saying what the line leaves out', async () => {
    await saveView(SPACE_ID, 'Grouped', {
      kind: 'query',
      spec: { ...TODO_SPEC, group_by: { key: { type: 'State' } }, sort: WORST_FIRST },
    })
    await saveView(SPACE_ID, 'Plain', { kind: 'query', spec: TODO_SPEC })
    renderPicker()
    const user = userEvent.setup()

    const menu = await openActions(user, 'Plain')
    expect(copyRow(menu)).not.toHaveAttribute('aria-disabled')
    expect(copyRow(menu)).not.toHaveAttribute('aria-describedby')
    expect(copyRow(menu)).toHaveTextContent(/^Copy as query block$/)
    await user.click(copyRow(menu))
    await waitFor(() =>
      expect(mockedToastSuccess).toHaveBeenCalledWith('Copied. Paste it into an empty line.'),
    )
    expect(mockedWriteText).toHaveBeenLastCalledWith('{{query budget state:TODO}}')
    expect(menu).not.toBeInTheDocument()

    await user.click(copyRow(await openActions(user, 'Grouped')))
    await waitFor(() =>
      expect(mockedToastSuccess).toHaveBeenLastCalledWith('Copied without its order and groups'),
    )
    expect(mockedWriteText).toHaveBeenLastCalledWith('{{query budget state:TODO}}')
  })

  it.each([
    [
      'words beside an age without a word',
      {
        ...TODO_SPEC,
        filter: {
          type: 'Leaf',
          primitive: { type: 'LastEdited', spec: { type: 'OlderThan', days: 45 } },
        } as const,
      },
      'Search words and these conditions do not fit in one block',
    ],
    [
      'only the words [[Page]]',
      { ...TODO_SPEC, filter: { type: 'And', children: [] } as const, fulltext: '[[Page]]' },
      'These search words do not fit in a block',
    ],
  ])(
    'turns the row off for a view with %s, and a screen reader hears why',
    async (_name, spec, why) => {
      await saveView(SPACE_ID, 'Unfit', { kind: 'query', spec })
      renderPicker()
      const user = userEvent.setup()
      const menu = await openActions(user, 'Unfit')
      const row = copyRow(menu)
      expect(row).toHaveAttribute('aria-disabled', 'true')
      expect(row).toHaveAccessibleDescription(why)
      expect(await axe(menu)).toHaveNoViolations()

      await user.click(row)
      expect(mockedWriteText).not.toHaveBeenCalled()
      expect(menu).toBeInTheDocument()
    },
  )

  it('shows the error of opening it for a view that cannot be read', async () => {
    await saveView(SPACE_ID, 'No filter', { kind: 'query', spec: { sort: [] } })
    renderPicker()
    const user = userEvent.setup()
    await user.click(
      await within(await openMenu(user)).findByRole('button', {
        name: t('pageBrowser.savedViews.apply', { name: 'No filter' }),
      }),
    )
    const opening = mockedToastError.mock.calls[0]
    expect(opening).toBeDefined()

    const menu = await openActions(user, 'No filter')
    expect(copyRow(menu)).not.toHaveAttribute('aria-disabled')
    await user.click(copyRow(menu))
    expect(mockedToastError.mock.calls[1]).toEqual(opening)
    expect(menu).not.toBeInTheDocument()
    expect(mockedWriteText).not.toHaveBeenCalled()
  })

  it('says so when the clipboard refuses', async () => {
    mockedWriteText.mockRejectedValueOnce(new Error('denied'))
    renderPicker()
    const user = userEvent.setup()
    await saveView(SPACE_ID, 'Plain', { kind: 'query', spec: TODO_SPEC })
    await user.click(copyRow(await openActions(user, 'Plain')))
    await waitFor(() =>
      expect(mockedToastError).toHaveBeenCalledWith(t('advancedQuery.savedViews.copyFailed')),
    )
    expect(mockedToastSuccess).not.toHaveBeenCalled()
  })

  it("has no axe violations, closed, open and on a view's own menu", async () => {
    const { container } = renderPicker()
    expect(await axe(container)).toHaveNoViolations()
    const user = userEvent.setup()
    const menu = await openMenu(user)
    await rowNames(menu)
    expect(await axe(menu)).toHaveNoViolations()
    await user.click(
      within(menu).getByRole('button', {
        name: t('pageBrowser.savedViews.actions', { name: 'My view' }),
      }),
    )
    expect(await axe(menu)).toHaveNoViolations()
  })
})
