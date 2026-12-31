/** What a page row's menu offers, and what each of its rows does. */

import { invoke } from '@tauri-apps/api/core'
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { type Action, toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { withOps } from '@/__tests__/fixtures'
import { answerInvokeFromMock, stubInvoke } from '@/__tests__/helpers/invoke'
import { answerNestedRename } from '@/__tests__/helpers/nested-rename'
import { type PageRowMenuPage, usePageRowMenu } from '@/components/PageBrowser/usePageRowMenu'
import { writeText } from '@/lib/clipboard'
import { t } from '@/lib/i18n'
import { blocks, SEED_IDS } from '@/lib/tauri-mock/seed'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { useUndoStore } from '@/stores/undo'

vi.mock('@/lib/clipboard', () => ({ writeText: vi.fn(async () => {}) }))

const mockedInvoke = vi.mocked(invoke)
const PAGE: PageRowMenuPage = {
  id: 'P1',
  title: 'Work/Plans',
  starred: false,
  holdsPages: false,
}
const heading = (id: string, content: string) => ({
  id,
  content,
  todo_state: null,
  priority: null,
  due_date: null,
  scheduled_date: null,
})
const actions = {
  onToggleStar: vi.fn(),
  onCreateUnder: vi.fn(),
  onDeleteRequest: vi.fn(),
}

/** The menu of `page` as a list of buttons, beside the dialogs its rows open. */
function Menu({ page }: { page: PageRowMenuPage }): React.ReactElement {
  const { menuItems, dialogs } = usePageRowMenu(actions)
  return (
    <>
      <ul>
        {menuItems(page).map((item) => (
          <li key={item.label}>
            <button type="button" onClick={item.onSelect}>
              {item.label}
            </button>
          </li>
        ))}
      </ul>
      {dialogs}
    </>
  )
}

const renderMenu = (page: Partial<PageRowMenuPage> = {}) =>
  render(<Menu page={{ ...PAGE, ...page }} />)

const labels = () =>
  within(screen.getByRole('list'))
    .getAllByRole('button')
    .map((b) => b.textContent)

const callsOf = (command: string) =>
  mockedInvoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args)

/** What the toasts of one kind said. */
const messagesOf = (kind: typeof toast.success) =>
  vi.mocked(kind).mock.calls.map(([message]) => message)

beforeEach(() => {
  vi.clearAllMocks()
  useSpaceStore.setState({
    currentSpaceId: 'S1',
    availableSpaces: [
      { id: 'S1', name: 'Personal', accent_color: null },
      { id: 'S2', name: 'Garden', accent_color: null },
    ],
    isReady: true,
  })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [{ pageId: 'P1', title: 'Work/Plans' }], label: 'Work/Plans' }],
    activeTabIndex: 0,
    tabsBySpace: {},
    activeTabIndexBySpace: {},
  })
})

describe('usePageRowMenu', () => {
  it('offers the page’s actions, in order', () => {
    renderMenu()
    expect(labels()).toEqual(['Bookmark', 'Copy link', 'Rename', 'Move to space…', 'Delete'])
  })

  it('offers a page under it to one that has some, and takes a bookmark away', async () => {
    const user = userEvent.setup()
    renderMenu({ holdsPages: true, starred: true })
    expect(labels().slice(0, 2)).toEqual(['Create page under Work/Plans', 'Remove bookmark'])
    await user.click(screen.getByRole('button', { name: 'Create page under Work/Plans' }))
    expect(actions.onCreateUnder.mock.calls).toEqual([['Work/Plans']])
    await user.click(screen.getByRole('button', { name: 'Remove bookmark' }))
    expect(actions.onToggleStar.mock.calls).toEqual([['P1']])
  })

  it('offers no move of a space’s own page, nor with one space', () => {
    const { unmount } = renderMenu({ id: 'S2' })
    expect(labels()).toEqual(['Bookmark', 'Copy link', 'Rename', 'Delete'])
    unmount()
    useSpaceStore.setState({
      availableSpaces: [{ id: 'S1', name: 'Personal', accent_color: null }],
    })
    renderMenu()
    expect(labels()).not.toContain('Move to space…')
  })

  it('keeps `menuItems` while nothing it offers changed, so no row renders for it', () => {
    const { result, rerender } = renderHook(() => usePageRowMenu(actions))
    const first = result.current.menuItems
    rerender()
    expect(result.current.menuItems).toBe(first)
  })

  it('offers a move once a second space is there', () => {
    const [personal, garden] = useSpaceStore.getState().availableSpaces
    if (!personal || !garden) throw new Error('two spaces are seeded')
    useSpaceStore.setState({ availableSpaces: [personal] })
    renderMenu()
    expect(labels()).not.toContain('Move to space…')
    act(() => {
      useSpaceStore.setState({ availableSpaces: [personal, garden] })
    })
    expect(labels()).toContain('Move to space…')
  })

  it('asks its caller to delete the page', async () => {
    const user = userEvent.setup()
    renderMenu()
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    expect(actions.onDeleteRequest.mock.calls).toEqual([[{ id: 'P1', name: 'Work/Plans' }]])
  })

  describe('Copy link', () => {
    it('copies a link to the page and says so', async () => {
      const user = userEvent.setup()
      renderMenu()
      await user.click(screen.getByRole('button', { name: 'Copy link' }))
      expect(vi.mocked(writeText).mock.calls).toEqual([['[[P1]]']])
      await waitFor(() =>
        expect(messagesOf(toast.success)).toEqual([t('palette.copyPageLinkSuccess')]),
      )
      expect(toast.error).not.toHaveBeenCalled()
    })

    it('says so when it could not', async () => {
      vi.mocked(writeText).mockRejectedValueOnce(new Error('denied'))
      const user = userEvent.setup()
      renderMenu()
      await user.click(screen.getByRole('button', { name: 'Copy link' }))
      await waitFor(() => expect(messagesOf(toast.error)).toEqual([t('palette.copyFailed')]))
      expect(toast.success).not.toHaveBeenCalled()
    })
  })

  describe('Rename', () => {
    const openRename = async (user: ReturnType<typeof userEvent.setup>) => {
      const { baseElement } = renderMenu()
      await user.click(screen.getByRole('button', { name: 'Rename' }))
      const field = await screen.findByRole('textbox', { name: 'Page title' })
      expect(field).toHaveValue('Work/Plans')
      expect(await axe(baseElement, { rules: { region: { enabled: false } } })).toHaveNoViolations()
      await user.clear(field)
      return field
    }

    it('saves the whole title, for undo and every copy of it', async () => {
      const opRef = { device_id: 'D', seq: 7 }
      stubInvoke(mockedInvoke, {
        edit_block: () => ({
          op_refs: [opRef],
          id: 'P1',
          block_type: 'page',
          content: 'Work/Ideas',
          parent_id: null,
          position: null,
          deleted_at: null,
          todo_state: null,
          priority: null,
          due_date: null,
          scheduled_date: null,
          page_id: 'P1',
        }),
        list_all_pages_in_space: () => [
          heading('P1', 'Work/Ideas'),
          heading('P2', 'Work/Plans/Q3'),
        ],
      })
      const onNewAction = vi.spyOn(useUndoStore.getState(), 'onNewAction')
      const user = userEvent.setup()
      await user.type(await openRename(user), 'Work/Ideas{Enter}')

      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Page renamed'))
      expect(callsOf('edit_block')).toEqual([
        { blockId: 'P1', toText: 'Work/Ideas', baseText: null },
      ])
      expect(onNewAction.mock.calls).toEqual([['P1', [opRef], 'rename:7']])
      expect(useTabsStore.getState().tabs[0]?.label).toBe('Work/Ideas')
      expect(useResolveStore.getState().resolveTitle('P1')).toBe('Work/Ideas')
      expect((await answerNestedRename(false)).renames).toEqual([
        { id: 'P2', from: 'Work/Plans/Q3', to: 'Work/Ideas/Q3' },
      ])
    })

    it('keeps the dialog open and says in it which rule refused a title', async () => {
      stubInvoke(mockedInvoke, {
        edit_block: () =>
          Promise.reject({ kind: 'validation', message: 'taken', code: 'DuplicatePageTitle' }),
      })
      const user = userEvent.setup()
      const field = await openRename(user)
      await user.type(field, 'Home{Enter}')
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'A page with this title already exists in this space',
      )
      expect(field).toHaveValue('Home')
      expect(messagesOf(toast.error)).toEqual([])
      expect(useTabsStore.getState().tabs[0]?.label).toBe('Work/Plans')
    })

    it('saves the typed title by the Retry of a failure that was no refusal', async () => {
      stubInvoke(mockedInvoke, { edit_block: () => Promise.reject(new Error('locked')) })
      const user = userEvent.setup()
      await user.type(await openRename(user), 'Home{Enter}')
      await waitFor(() => expect(messagesOf(toast.error)).toEqual(['Failed to rename page']))

      const action = vi.mocked(toast.error).mock.lastCall?.[1]?.action as unknown as {
        onClick: () => void
      }
      act(() => action.onClick())
      const save = { blockId: 'P1', toText: 'Home', baseText: null }
      await waitFor(() => expect(callsOf('edit_block')).toEqual([save, save]))
    })

    it('writes nothing when the title stays as it was', async () => {
      const user = userEvent.setup()
      await user.type(await openRename(user), 'Work/Plans{Enter}')
      await waitFor(() => expect(screen.queryByRole('textbox')).not.toBeInTheDocument())
      expect(callsOf('edit_block')).toEqual([])
      expect(toast.success).not.toHaveBeenCalled()
    })
  })

  it('starts the rename of a page without a title empty, and calls it Untitled elsewhere', async () => {
    const user = userEvent.setup()
    renderMenu({ title: '' })
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    expect(actions.onDeleteRequest.mock.calls).toEqual([[{ id: 'P1', name: 'Untitled' }]])
    await user.click(screen.getByRole('button', { name: 'Rename' }))
    expect(await screen.findByRole('textbox', { name: 'Page title' })).toHaveValue('')
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'Move to space…' }))
    expect(await screen.findByRole('dialog', { name: 'Move “Untitled” to' })).toBeInTheDocument()
  })

  describe('Move to space…', () => {
    const openMove = async (user: ReturnType<typeof userEvent.setup>) => {
      renderMenu()
      await user.click(screen.getByRole('button', { name: 'Move to space…' }))
      return await screen.findByRole('dialog', { name: 'Move “Work/Plans” to' })
    }

    it('lists the other spaces and moves the page to the one picked', async () => {
      stubInvoke(mockedInvoke, {
        preview_space_move: () => [],
        move_blocks_to_space: () => withOps({ moved: 1 }),
      })
      const markMovedOut = vi.spyOn(useResolveStore.getState(), 'markMovedOut')
      const user = userEvent.setup()
      const dialog = await openMove(user)
      expect(within(dialog).queryByRole('button', { name: 'Personal' })).not.toBeInTheDocument()
      expect(await axe(dialog)).toHaveNoViolations()
      await user.click(within(dialog).getByRole('button', { name: 'Garden' }))

      await waitFor(() => expect(messagesOf(toast.success)).toEqual(['Page moved to Garden']))
      expect(callsOf('move_blocks_to_space')).toEqual([
        { blockIds: ['P1'], spaceId: 'S2', acknowledgedLoss: null },
      ])
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(useTabsStore.getState().tabs.flatMap((tab) => tab.pageStack)).toEqual([])
      // The space the page left offers it as a link no more.
      expect(markMovedOut.mock.calls).toEqual([['S1', ['P1']]])
    })

    it('takes the move back from its message, and the space offers the page again', async () => {
      await answerInvokeFromMock(mockedInvoke)
      const [home, page, moved] = [
        SEED_IDS.SPACE_PERSONAL,
        SEED_IDS.PAGE_QUICK_NOTES,
        'Quick Notes',
      ]
      useSpaceStore.setState({
        currentSpaceId: home,
        availableSpaces: [
          { id: home, name: 'Personal', accent_color: null },
          { id: SEED_IDS.SPACE_WORK, name: 'Work', accent_color: null },
        ],
      })
      const { set, resolveStatus } = useResolveStore.getState()
      set(page, moved, false)
      const user = userEvent.setup()
      renderMenu({ id: page, title: moved })
      await user.click(screen.getByRole('button', { name: 'Move to space…' }))
      await user.click(await screen.findByRole('button', { name: 'Work' }))
      await waitFor(() => expect(messagesOf(toast.success)).toEqual(['Page moved to Work']))
      expect(blocks.get(page)?.['space_id']).toBe(SEED_IDS.SPACE_WORK)
      expect(resolveStatus(page)).toBe('deleted')

      const action = vi.mocked(toast.success).mock.calls[0]?.[1]?.action as Action
      act(() => action.onClick({} as React.MouseEvent<HTMLButtonElement>))

      await waitFor(() => expect(resolveStatus(page)).toBe('active'))
      expect(blocks.get(page)?.['space_id']).toBe(home)
    })

    it('says so when the page did not move', async () => {
      stubInvoke(mockedInvoke, {
        preview_space_move: () => Promise.reject({ kind: 'database', message: 'locked' }),
      })
      const user = userEvent.setup()
      await user.click(within(await openMove(user)).getByRole('button', { name: 'Garden' }))
      await waitFor(() => expect(messagesOf(toast.error)).toEqual([t('space.moveFailed')]))
      expect(callsOf('move_blocks_to_space')).toEqual([])
      expect(useTabsStore.getState().tabs[0]?.label).toBe('Work/Plans')
    })
  })

  describe('of a folder', () => {
    function FolderMenu({ path }: { path: string }): React.ReactElement {
      const { folderMenuItems, dialogs } = usePageRowMenu(actions)
      return (
        <>
          <ul>
            {folderMenuItems(path).map((item) => (
              <li key={item.label}>
                <button type="button" onClick={item.onSelect}>
                  {item.label}
                </button>
              </li>
            ))}
          </ul>
          {dialogs}
        </>
      )
    }

    const pages = [
      heading('P1', 'Money/2025'),
      heading('P2', 'Money/2026/Taxes'),
      heading('P3', 'Moneybox'),
      heading('P4', 'Finance/2025'),
    ]

    const renameTo = async (name: string) => {
      const user = userEvent.setup()
      const { baseElement } = render(<FolderMenu path="Money" />)
      await user.click(screen.getByRole('button', { name: 'Rename' }))
      const field = await screen.findByRole('textbox', { name: 'Folder name' })
      expect(field).toHaveValue('Money')
      expect(await axe(baseElement, { rules: { region: { enabled: false } } })).toHaveNoViolations()
      await user.clear(field)
      await user.type(field, `${name}{Enter}`)
      return user
    }

    it('makes a page in it, and leaves the names of tags’ pages to the tags', async () => {
      const user = userEvent.setup()
      const { unmount } = render(<FolderMenu path="Money" />)
      expect(labels()).toEqual(['Create page under Money', 'Rename'])
      await user.click(screen.getByRole('button', { name: 'Create page under Money' }))
      expect(actions.onCreateUnder.mock.calls).toEqual([['Money']])
      unmount()
      render(<FolderMenu path="Tag" />)
      expect(labels()).toEqual(['Create page under Tag'])
    })

    it('says that a page changed in the meantime was left out', async () => {
      stubInvoke(mockedInvoke, {
        list_all_pages_in_space: () => pages,
        edit_blocks_batch: () => ({
          skipped: ['P1'],
          op_refs: [{ device_id: 'D', seq: 7 }],
        }),
        batch_resolve: () => [],
        list_all_tags_in_space: () => [],
        list_spaces: () => [],
      })
      await renameTo('Budget')
      await waitFor(() =>
        expect(messagesOf(toast.success)).toEqual([
          '1 page renamed. Not renamed: 1, changed in the meantime',
        ]),
      )
    })

    it('renames the pages in it, and *Undo* takes that back', async () => {
      const opRef = { device_id: 'D', seq: 7 }
      stubInvoke(mockedInvoke, {
        list_all_pages_in_space: () => pages,
        edit_blocks_batch: () => ({ skipped: [], op_refs: [opRef] }),
        // What the pages shown are read again with.
        batch_resolve: () => [],
        list_all_tags_in_space: () => [],
        list_spaces: () => [],
      })
      await renameTo('Budget')

      await waitFor(() => expect(messagesOf(toast.success)).toEqual(['2 pages renamed']))
      expect(callsOf('edit_blocks_batch')).toEqual([
        {
          edits: [
            { blockId: 'P2', expected: 'Money/2026/Taxes', toText: 'Budget/2026/Taxes' },
            { blockId: 'P1', expected: 'Money/2025', toText: 'Budget/2025' },
          ],
        },
      ])
      // On both, so that taking it back gives each its old title.
      for (const id of ['P1', 'P2']) {
        const stack = useUndoStore.getState().pages.get(id)?.undoStack
        expect(stack?.map((e) => e.refs)).toEqual([[opRef]])
      }
      expect(vi.mocked(toast.success).mock.lastCall?.[1]?.action).toMatchObject({ label: 'Undo' })
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('renames the page with the folder’s own title too', async () => {
      stubInvoke(mockedInvoke, {
        list_all_pages_in_space: () => [heading('P0', 'Money'), ...pages],
        edit_blocks_batch: () => ({ skipped: [], op_refs: [{ device_id: 'D', seq: 7 }] }),
        batch_resolve: () => [],
        list_all_tags_in_space: () => [],
        list_spaces: () => [],
      })
      await renameTo('Budget')
      await waitFor(() => expect(messagesOf(toast.success)).toEqual(['3 pages renamed']))
      const [{ edits }] = callsOf('edit_blocks_batch') as [{ edits: unknown[] }]
      expect(edits).toContainEqual({ blockId: 'P0', expected: 'Money', toText: 'Budget' })
    })

    it('writes nothing when the folder’s pages have gone meanwhile', async () => {
      stubInvoke(mockedInvoke, { list_all_pages_in_space: () => [heading('P3', 'Moneybox')] })
      await renameTo('Budget')
      await waitFor(() => expect(messagesOf(toast.error)).toEqual([t('nestedRename.pagesFailed')]))
      expect(callsOf('edit_blocks_batch')).toEqual([])
    })

    it('renames nothing when one of the new titles is taken, and says so in the dialog', async () => {
      stubInvoke(mockedInvoke, { list_all_pages_in_space: () => pages })
      await renameTo('Finance')
      expect(await screen.findByRole('alert')).toHaveTextContent(t('nestedRename.pagesTaken'))
      expect(callsOf('edit_blocks_batch')).toEqual([])
    })

    it('offers to try again when the write failed', async () => {
      stubInvoke(mockedInvoke, {
        list_all_pages_in_space: () => pages,
        edit_blocks_batch: () => Promise.reject(new Error('locked')),
      })
      await renameTo('Budget')
      await waitFor(() => expect(messagesOf(toast.error)).toEqual([t('nestedRename.pagesFailed')]))
      expect(toast.success).not.toHaveBeenCalled()

      // Taken since, and the dialog that would say so is closed.
      stubInvoke(mockedInvoke, {
        list_all_pages_in_space: () => [...pages, heading('P9', 'Budget/2025')],
      })
      const action = vi.mocked(toast.error).mock.lastCall?.[1]?.action as unknown as {
        onClick: () => void
      }
      act(() => action.onClick())
      await waitFor(() =>
        expect(messagesOf(toast.error)).toEqual([
          t('nestedRename.pagesFailed'),
          t('nestedRename.pagesTaken'),
        ]),
      )
    })
  })
})
